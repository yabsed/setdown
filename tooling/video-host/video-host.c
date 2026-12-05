// setdown-video-host: plays one video with libmpv outside the Electron process.
//
// Why a separate process: a decoder takes arbitrary files and may crash; the app holds unsaved documents and must not
// go down with it. It also keeps this FFmpeg apart from the one inside Electron.
//
// Channels (set up by apps/desktop/src/main/video/video-host.ts):
//   fd 0  commands for this program, one text line each: size W H | release GENERATION SLOT | visible 0|1 | probe | quit
//   fd 1  events from this program, one JSON object per line: ready, pool, memory, frame, fatal
//   fd 2  log lines
//   fd 3  mpv's own JSON channel (input-ipc-client): every playback command and property goes there untouched
//   fd N  (--fd-socket N) a unix socket over which the buffers' descriptors travel as SCM_RIGHTS
//
// Pictures leave in one of two ways. "gpu": mpv draws into dmabufs that Chromium imports without a copy.
// "software": mpv draws into a shared memory file that the main process reads. The second needs no GPU at all.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/eventfd.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <GLES2/gl2.h>
#include <gbm.h>
#include <mpv/client.h>
#include <mpv/render.h>
#include <mpv/render_gl.h>

#ifndef EGL_PLATFORM_GBM_KHR
#define EGL_PLATFORM_GBM_KHR 0x31D7
#endif
#ifndef DRM_FORMAT_MOD_INVALID
#define DRM_FORMAT_MOD_INVALID 0x00ffffffffffffffULL
#endif

enum { GPU_SLOTS = 4, SOFTWARE_SLOTS = 2, MAX_SLOTS = 4 };

// The two colours of the self-test picture (left half, right half), as R, G, B. The renderer knows the same values.
static const uint8_t PROBE_LEFT[3] = { 32, 128, 224 };
static const uint8_t PROBE_RIGHT[3] = { 240, 200, 16 };

struct gl_functions {
  void (*GenTextures)(GLsizei, GLuint *);
  void (*BindTexture)(GLenum, GLuint);
  void (*TexParameteri)(GLenum, GLenum, GLint);
  void (*DeleteTextures)(GLsizei, const GLuint *);
  void (*GenFramebuffers)(GLsizei, GLuint *);
  void (*BindFramebuffer)(GLenum, GLuint);
  void (*FramebufferTexture2D)(GLenum, GLenum, GLenum, GLuint, GLint);
  GLenum (*CheckFramebufferStatus)(GLenum);
  void (*DeleteFramebuffers)(GLsizei, const GLuint *);
  void (*Finish)(void);
  void (*ClearColor)(GLfloat, GLfloat, GLfloat, GLfloat);
  void (*Clear)(GLbitfield);
  void (*Enable)(GLenum);
  void (*Disable)(GLenum);
  void (*Scissor)(GLint, GLint, GLsizei, GLsizei);
  void (*Viewport)(GLint, GLint, GLsizei, GLsizei);
  const GLubyte *(*GetString)(GLenum);
  void (*EGLImageTargetTexture2DOES)(GLenum, void *);
  EGLImageKHR (*CreateImageKHR)(EGLDisplay, EGLContext, EGLenum, EGLClientBuffer, const EGLint *);
  EGLBoolean (*DestroyImageKHR)(EGLDisplay, EGLImageKHR);
};

struct slot {
  bool busy;
  struct gbm_bo *bo;
  int fd;
  EGLImageKHR image;
  GLuint texture, framebuffer;
};

static struct {
  mpv_handle *mpv;
  mpv_render_context *render;
  int wake_fd, fd_socket;
  bool software, visible, redraw_wanted, quitting;
  int wanted_width, wanted_height;   // what the page asked for
  int width, height;                 // what the current buffers have
  unsigned generation;
  unsigned long serial;
  struct slot slots[MAX_SLOTS];
  int slot_count;
  // gpu
  int drm_fd;
  struct gbm_device *gbm;
  EGLDisplay display;
  EGLContext context;
  struct gl_functions gl;
  uint32_t stride;
  uint64_t modifier;
  // software
  const char *memory_directory;
  char memory_path[512];
  int memory_fd;
  uint8_t *memory;
  size_t memory_size, memory_stride;
  uint32_t background;                 // the colour around the picture, as the bytes R G B 255
  int osd_width, osd_height, margin_left, margin_right, margin_top, margin_bottom;   // where mpv put the picture
} S = { .wake_fd = -1, .fd_socket = -1, .visible = true, .drm_fd = -1, .memory_fd = -1 };

static void log_line(const char *format, ...) {
  va_list arguments;
  va_start(arguments, format);
  fputs("[video-host] ", stderr);
  vfprintf(stderr, format, arguments);
  fputc('\n', stderr);
  va_end(arguments);
}

// Writes one JSON string body, escaping what JSON requires. Text from drivers and paths goes through here.
static void json_string(FILE *out, const char *text) {
  fputc('"', out);
  for (const unsigned char *p = (const unsigned char *)(text ? text : ""); *p; p++) {
    if (*p == '"' || *p == '\\') { fputc('\\', out); fputc(*p, out); }
    else if (*p < 0x20) fprintf(out, "\\u%04x", *p);
    else fputc(*p, out);
  }
  fputc('"', out);
}

static void wake(void) {
  uint64_t one = 1;
  if (write(S.wake_fd, &one, sizeof one) < 0) { /* the counter is full: a wake-up is already pending */ }
}
static void on_mpv_wakeup(void *unused) { (void)unused; wake(); }

// ---------------------------------------------------------------------------------------------------------- gpu

static void *load_gl(void *unused, const char *name) { (void)unused; return (void *)eglGetProcAddress(name); }

static bool gpu_start(const char *render_node) {
  static const char *const fallbacks[] = { "/dev/dri/renderD128", "/dev/dri/renderD129", "/dev/dri/renderD130", NULL };
  for (int index = -1; S.drm_fd < 0; index++) {
    const char *node = index < 0 ? render_node : fallbacks[index];
    if (index >= 0 && !node) break;
    if (!node || !*node) continue;
    S.drm_fd = open(node, O_RDWR | O_CLOEXEC);
    if (S.drm_fd < 0) log_line("cannot open %s: %s", node, strerror(errno));
    // A named node is the GPU Chromium draws with; another one would hand it buffers from a different device.
    if (index < 0 && S.drm_fd < 0) return false;
  }
  if (S.drm_fd < 0) return false;
  S.gbm = gbm_create_device(S.drm_fd);
  if (!S.gbm) { log_line("gbm_create_device failed"); return false; }
  S.display = eglGetPlatformDisplay(EGL_PLATFORM_GBM_KHR, S.gbm, NULL);
  if (S.display == EGL_NO_DISPLAY || !eglInitialize(S.display, NULL, NULL)) { log_line("EGL has no display for this GPU"); return false; }
  if (!eglBindAPI(EGL_OPENGL_ES_API)) { log_line("EGL has no OpenGL ES"); return false; }
  static const EGLint config_attributes[] = { EGL_SURFACE_TYPE, EGL_DONT_CARE, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT, EGL_NONE };
  EGLConfig config = NULL;
  EGLint config_count = 0;
  if (!eglChooseConfig(S.display, config_attributes, &config, 1, &config_count) || config_count < 1) config = NULL;   // EGL_NO_CONFIG_KHR
  static const EGLint context_attributes[] = { EGL_CONTEXT_MAJOR_VERSION, 3, EGL_NONE };
  S.context = eglCreateContext(S.display, config, EGL_NO_CONTEXT, context_attributes);
  if (S.context == EGL_NO_CONTEXT) { log_line("cannot create an OpenGL ES 3 context (0x%x)", eglGetError()); return false; }
  if (!eglMakeCurrent(S.display, EGL_NO_SURFACE, EGL_NO_SURFACE, S.context)) { log_line("the driver has no surfaceless contexts (0x%x)", eglGetError()); return false; }

  bool complete = true;
#define LOAD(field, symbol) do { *(void **)&S.gl.field = (void *)eglGetProcAddress(symbol); if (!S.gl.field) { log_line("missing %s", symbol); complete = false; } } while (0)
  LOAD(GenTextures, "glGenTextures"); LOAD(BindTexture, "glBindTexture"); LOAD(TexParameteri, "glTexParameteri");
  LOAD(DeleteTextures, "glDeleteTextures"); LOAD(GenFramebuffers, "glGenFramebuffers"); LOAD(BindFramebuffer, "glBindFramebuffer");
  LOAD(FramebufferTexture2D, "glFramebufferTexture2D"); LOAD(CheckFramebufferStatus, "glCheckFramebufferStatus");
  LOAD(DeleteFramebuffers, "glDeleteFramebuffers"); LOAD(Finish, "glFinish"); LOAD(ClearColor, "glClearColor"); LOAD(Clear, "glClear");
  LOAD(Enable, "glEnable"); LOAD(Disable, "glDisable"); LOAD(Scissor, "glScissor"); LOAD(Viewport, "glViewport"); LOAD(GetString, "glGetString");
  LOAD(EGLImageTargetTexture2DOES, "glEGLImageTargetTexture2DOES"); LOAD(CreateImageKHR, "eglCreateImageKHR"); LOAD(DestroyImageKHR, "eglDestroyImageKHR");
#undef LOAD
  if (!complete) return false;
  const char *extensions = eglQueryString(S.display, EGL_EXTENSIONS);
  if (!extensions || !strstr(extensions, "EGL_EXT_image_dma_buf_import")) { log_line("EGL cannot import dmabufs"); return false; }
  return true;
}

static void gpu_free_pool(void) {
  for (int index = 0; index < S.slot_count; index++) {
    struct slot *slot = &S.slots[index];
    if (slot->framebuffer) S.gl.DeleteFramebuffers(1, &slot->framebuffer);
    if (slot->texture) S.gl.DeleteTextures(1, &slot->texture);
    if (slot->image) S.gl.DestroyImageKHR(S.display, slot->image);
    if (slot->fd >= 0) close(slot->fd);
    if (slot->bo) gbm_bo_destroy(slot->bo);
    *slot = (struct slot){ .fd = -1 };
  }
  S.slot_count = 0;
}

static bool gpu_make_slot(struct slot *slot, int width, int height) {
  // Chromium imports a buffer only when its modifier is spelled out; an implicit one comes out black there.
  uint64_t linear = 0;   // DRM_FORMAT_MOD_LINEAR
  slot->bo = gbm_bo_create_with_modifiers(S.gbm, (uint32_t)width, (uint32_t)height, GBM_FORMAT_ARGB8888, &linear, 1);
  if (!slot->bo) slot->bo = gbm_bo_create(S.gbm, (uint32_t)width, (uint32_t)height, GBM_FORMAT_ARGB8888, GBM_BO_USE_RENDERING | GBM_BO_USE_LINEAR);
  if (!slot->bo) { log_line("the GPU gives no %dx%d buffer", width, height); return false; }
  slot->fd = gbm_bo_get_fd(slot->bo);
  if (slot->fd < 0) { log_line("the buffer has no descriptor"); return false; }
  S.stride = gbm_bo_get_stride(slot->bo);
  S.modifier = gbm_bo_get_modifier(slot->bo);
  EGLint attributes[20];
  int count = 0;
#define ATTRIBUTE(name, value) do { attributes[count++] = (name); attributes[count++] = (EGLint)(value); } while (0)
  ATTRIBUTE(EGL_WIDTH, width); ATTRIBUTE(EGL_HEIGHT, height); ATTRIBUTE(EGL_LINUX_DRM_FOURCC_EXT, GBM_FORMAT_ARGB8888);
  ATTRIBUTE(EGL_DMA_BUF_PLANE0_FD_EXT, slot->fd); ATTRIBUTE(EGL_DMA_BUF_PLANE0_OFFSET_EXT, 0); ATTRIBUTE(EGL_DMA_BUF_PLANE0_PITCH_EXT, S.stride);
  if (S.modifier != DRM_FORMAT_MOD_INVALID) {
    ATTRIBUTE(EGL_DMA_BUF_PLANE0_MODIFIER_LO_EXT, S.modifier & 0xffffffffu);
    ATTRIBUTE(EGL_DMA_BUF_PLANE0_MODIFIER_HI_EXT, S.modifier >> 32);
  }
#undef ATTRIBUTE
  attributes[count] = EGL_NONE;
  slot->image = S.gl.CreateImageKHR(S.display, EGL_NO_CONTEXT, EGL_LINUX_DMA_BUF_EXT, NULL, attributes);
  if (!slot->image) { log_line("EGL does not take its own buffer back (0x%x)", eglGetError()); return false; }
  S.gl.GenTextures(1, &slot->texture);
  S.gl.BindTexture(GL_TEXTURE_2D, slot->texture);
  S.gl.TexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
  S.gl.TexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
  S.gl.EGLImageTargetTexture2DOES(GL_TEXTURE_2D, slot->image);
  S.gl.GenFramebuffers(1, &slot->framebuffer);
  S.gl.BindFramebuffer(GL_FRAMEBUFFER, slot->framebuffer);
  S.gl.FramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, slot->texture, 0);
  bool complete = S.gl.CheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE;
  S.gl.BindFramebuffer(GL_FRAMEBUFFER, 0);
  S.gl.BindTexture(GL_TEXTURE_2D, 0);
  if (!complete) log_line("the buffer cannot be drawn into");
  return complete;
}

static bool send_descriptors(void) {
  int descriptors[MAX_SLOTS];
  for (int index = 0; index < S.slot_count; index++) descriptors[index] = S.slots[index].fd;
  char byte = 'p';
  struct iovec part = { .iov_base = &byte, .iov_len = 1 };
  union { struct cmsghdr header; char space[CMSG_SPACE(sizeof(int) * MAX_SLOTS)]; } control;
  memset(&control, 0, sizeof control);
  struct msghdr message = { .msg_iov = &part, .msg_iovlen = 1, .msg_control = control.space, .msg_controllen = CMSG_SPACE(sizeof(int) * (size_t)S.slot_count) };
  struct cmsghdr *header = CMSG_FIRSTHDR(&message);
  header->cmsg_level = SOL_SOCKET;
  header->cmsg_type = SCM_RIGHTS;
  header->cmsg_len = CMSG_LEN(sizeof(int) * (size_t)S.slot_count);
  memcpy(CMSG_DATA(header), descriptors, sizeof(int) * (size_t)S.slot_count);
  if (sendmsg(S.fd_socket, &message, MSG_NOSIGNAL) < 0) { log_line("cannot pass the buffers on: %s", strerror(errno)); return false; }
  return true;
}

static bool gpu_make_pool(int width, int height) {
  gpu_free_pool();
  S.width = S.height = 0;
  S.slot_count = GPU_SLOTS;
  for (int index = 0; index < GPU_SLOTS; index++) S.slots[index] = (struct slot){ .fd = -1 };
  for (int index = 0; index < GPU_SLOTS; index++)
    if (!gpu_make_slot(&S.slots[index], width, height)) { gpu_free_pool(); return false; }
  S.generation++;
  // The descriptors go first: when the line below is read, they are already waiting in the socket.
  if (!send_descriptors()) { gpu_free_pool(); return false; }
  S.width = width;
  S.height = height;
  char modifier[32];
  snprintf(modifier, sizeof modifier, "%llu", (unsigned long long)S.modifier);
  printf("{\"event\":\"pool\",\"generation\":%u,\"width\":%d,\"height\":%d,\"stride\":%u,\"modifier\":\"%s\",\"explicitModifier\":%s,\"slots\":%d}\n",
    S.generation, width, height, S.stride, modifier, S.modifier != DRM_FORMAT_MOD_INVALID ? "true" : "false", S.slot_count);
  return true;
}

// ----------------------------------------------------------------------------------------------------- software

static void software_free_pool(void) {
  if (S.memory) munmap(S.memory, S.memory_size);
  if (S.memory_fd >= 0) close(S.memory_fd);
  if (S.memory_path[0]) unlink(S.memory_path);   // already gone when the main process took it over
  S.memory = NULL; S.memory_fd = -1; S.memory_path[0] = 0; S.memory_size = 0; S.slot_count = 0;
}

static bool software_make_pool(int width, int height) {
  software_free_pool();
  S.width = S.height = 0;
  S.memory_stride = (((size_t)width * 4) + 63) & ~(size_t)63;
  S.memory_size = S.memory_stride * (size_t)height * SOFTWARE_SLOTS;
  static unsigned counter;
  snprintf(S.memory_path, sizeof S.memory_path, "%s/setdown-video-%d-%u", S.memory_directory, (int)getpid(), ++counter);
  S.memory_fd = open(S.memory_path, O_RDWR | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  if (S.memory_fd < 0 || ftruncate(S.memory_fd, (off_t)S.memory_size) < 0) {
    log_line("cannot make %s: %s", S.memory_path, strerror(errno));
    software_free_pool();
    return false;
  }
  S.memory = mmap(NULL, S.memory_size, PROT_READ | PROT_WRITE, MAP_SHARED, S.memory_fd, 0);
  if (S.memory == MAP_FAILED) { S.memory = NULL; log_line("cannot map the picture memory: %s", strerror(errno)); software_free_pool(); return false; }
  S.slot_count = SOFTWARE_SLOTS;
  for (int index = 0; index < SOFTWARE_SLOTS; index++) S.slots[index] = (struct slot){ .fd = -1 };
  S.generation++;
  S.width = width;
  S.height = height;
  printf("{\"event\":\"memory\",\"generation\":%u,\"width\":%d,\"height\":%d,\"stride\":%zu,\"slots\":%d,\"path\":", S.generation, width, height, S.memory_stride, S.slot_count);
  json_string(stdout, S.memory_path);
  printf("}\n");
  return true;
}

// mpv's software renderer leaves the area around the picture black whatever `background-color` says (video/out/
// libmpv_sw.c clears it). The GPU renderer paints it in that colour, and the two must look the same, so the colour
// is put in here: every untouched pixel of that area is a zero word. Text mpv drew there is kept as it is.
static void software_fill_surround(uint8_t *picture) {
  if (S.osd_width != S.width || S.osd_height != S.height) return;   // the margins are those of another size
  int left = S.margin_left, right = S.width - S.margin_right, top = S.margin_top, bottom = S.height - S.margin_bottom;
  if (left < 0) left = 0;
  if (top < 0) top = 0;
  if (right > S.width) right = S.width;
  if (bottom > S.height) bottom = S.height;
  if (left >= right || top >= bottom) return;
  for (int y = 0; y < S.height; y++) {
    uint32_t *row = (uint32_t *)(void *)(picture + (size_t)y * S.memory_stride);
    bool beside = y >= top && y < bottom;
    for (int x = 0, end = beside ? left : S.width; x < end; x++) if (!row[x]) row[x] = S.background;
    if (beside) for (int x = right; x < S.width; x++) if (!row[x]) row[x] = S.background;
  }
}

// Chromium takes the fourth byte of a pixel as its opacity even where the format calls it padding, and mpv leaves
// that byte zero wherever it drew text or cleared the surround: such pixels would let the previous picture show
// through. Every pixel leaves here opaque.
static void software_make_opaque(uint8_t *picture) {
  for (int y = 0; y < S.height; y++) {
    uint8_t *row = picture + (size_t)y * S.memory_stride;
    for (int x = 0; x < S.width; x++) row[(size_t)x * 4 + 3] = 0xFF;
  }
}

// "#RRGGBB" or mpv's own "#AARRGGBB".
static void read_background(const char *text) {
  if (!text || text[0] != '#') return;
  size_t length = strlen(text);
  if (length != 7 && length != 9) return;
  unsigned long value = strtoul(text + (length == 9 ? 3 : 1), NULL, 16);
  uint8_t bytes[4] = { (uint8_t)(value >> 16), (uint8_t)(value >> 8), (uint8_t)value, 255 };
  memcpy(&S.background, bytes, 4);
}

static void read_margins(const mpv_node *node) {
  if (!node || node->format != MPV_FORMAT_NODE_MAP) return;
  const mpv_node_list *list = node->u.list;
  for (int index = 0; index < list->num; index++) {
    if (list->values[index].format != MPV_FORMAT_INT64) continue;
    int value = (int)list->values[index].u.int64;
    const char *key = list->keys[index];
    if (!strcmp(key, "w")) S.osd_width = value;
    else if (!strcmp(key, "h")) S.osd_height = value;
    else if (!strcmp(key, "ml")) S.margin_left = value;
    else if (!strcmp(key, "mr")) S.margin_right = value;
    else if (!strcmp(key, "mt")) S.margin_top = value;
    else if (!strcmp(key, "mb")) S.margin_bottom = value;
  }
}

// Lines mpv writes each time it starts here, about things this program leaves out on purpose.
static bool expected_complaint(const mpv_event_log_message *message) {
  return strstr(message->text, "compiled without LittleCMS") || !strcmp(message->prefix, "libmpv_render/drmprime-overlay");
}

// -------------------------------------------------------------------------------------------------------- frames

static bool make_pool(void) {
  int width = S.wanted_width, height = S.wanted_height;
  if (width < 1 || height < 1) return false;
  if (width == S.width && height == S.height && S.slot_count) return true;
  return S.software ? software_make_pool(width, height) : gpu_make_pool(width, height);
}

static int free_slot(void) {
  for (int index = 0; index < S.slot_count; index++) if (!S.slots[index].busy) return index;
  return -1;
}

static void announce_frame(int slot, bool probe) {
  S.slots[slot].busy = true;
  printf("{\"event\":\"frame\",\"generation\":%u,\"slot\":%d,\"serial\":%lu%s}\n", S.generation, slot, ++S.serial, probe ? ",\"probe\":true" : "");
  fflush(stdout);
}

// Tells mpv the frame was dealt with without drawing it: playback keeps its pace while nobody is looking.
static void skip_frame(void) {
  int skip = 1;
  mpv_opengl_fbo target = { .fbo = 0, .w = 1, .h = 1 };
  int size[2] = { 1, 1 };
  size_t stride = 4;
  uint8_t pixel[4];
  mpv_render_param gpu[] = { { MPV_RENDER_PARAM_SKIP_RENDERING, &skip }, { MPV_RENDER_PARAM_OPENGL_FBO, &target }, { MPV_RENDER_PARAM_INVALID, NULL } };
  mpv_render_param software[] = { { MPV_RENDER_PARAM_SKIP_RENDERING, &skip }, { MPV_RENDER_PARAM_SW_SIZE, size }, { MPV_RENDER_PARAM_SW_FORMAT, "rgb0" },
    { MPV_RENDER_PARAM_SW_STRIDE, &stride }, { MPV_RENDER_PARAM_SW_POINTER, pixel }, { MPV_RENDER_PARAM_INVALID, NULL } };
  mpv_render_context_render(S.render, S.software ? software : gpu);
}

static void draw_frame(void) {
  if (!S.render) return;
  if (!S.visible || !make_pool()) { S.redraw_wanted = true; skip_frame(); return; }
  int index = free_slot();
  // Every buffer is still on its way to the screen: drop this picture and draw again when one comes back.
  if (index < 0) { S.redraw_wanted = true; skip_frame(); return; }
  S.redraw_wanted = false;
  if (S.software) {
    int size[2] = { S.width, S.height };
    size_t stride = S.memory_stride;
    mpv_render_param parameters[] = { { MPV_RENDER_PARAM_SW_SIZE, size }, { MPV_RENDER_PARAM_SW_FORMAT, "rgb0" }, { MPV_RENDER_PARAM_SW_STRIDE, &stride },
      { MPV_RENDER_PARAM_SW_POINTER, S.memory + (size_t)index * S.memory_stride * (size_t)S.height }, { MPV_RENDER_PARAM_INVALID, NULL } };
    if (mpv_render_context_render(S.render, parameters) < 0) return;
    // mpv says where it put the picture only after it drew at a new size. That first drawing is not shown (its
    // surround would flash black); the same picture is drawn again when the margins arrive. A few times at most:
    // a picture with a black surround is better than none.
    static int held;
    if ((S.osd_width != S.width || S.osd_height != S.height) && held < 4) { held++; S.redraw_wanted = true; return; }
    held = 0;
    software_fill_surround(S.memory + (size_t)index * S.memory_stride * (size_t)S.height);
    software_make_opaque(S.memory + (size_t)index * S.memory_stride * (size_t)S.height);
  } else {
    mpv_opengl_fbo target = { .fbo = (int)S.slots[index].framebuffer, .w = S.width, .h = S.height, .internal_format = 0 };
    int flip = 0;   // row 0 of the buffer is the top line, which is what mpv draws when it is not flipped
    mpv_render_param parameters[] = { { MPV_RENDER_PARAM_OPENGL_FBO, &target }, { MPV_RENDER_PARAM_FLIP_Y, &flip }, { MPV_RENDER_PARAM_INVALID, NULL } };
    if (mpv_render_context_render(S.render, parameters) < 0) return;
    S.gl.Finish();   // the other process samples the buffer next; the drawing has to be in it by then
  }
  announce_frame(index, false);
}

// Draws the two-colour self-test picture. A black or wrong picture is the only sign that Chromium cannot use our buffers.
static void draw_probe(void) {
  if (S.software || !make_pool()) return;
  int index = free_slot();
  if (index < 0) return;
  S.gl.BindFramebuffer(GL_FRAMEBUFFER, S.slots[index].framebuffer);
  S.gl.Viewport(0, 0, S.width, S.height);
  S.gl.Enable(GL_SCISSOR_TEST);
  S.gl.Scissor(0, 0, S.width / 2, S.height);
  S.gl.ClearColor(PROBE_LEFT[0] / 255.0f, PROBE_LEFT[1] / 255.0f, PROBE_LEFT[2] / 255.0f, 1.0f);
  S.gl.Clear(GL_COLOR_BUFFER_BIT);
  S.gl.Scissor(S.width / 2, 0, S.width - S.width / 2, S.height);
  S.gl.ClearColor(PROBE_RIGHT[0] / 255.0f, PROBE_RIGHT[1] / 255.0f, PROBE_RIGHT[2] / 255.0f, 1.0f);
  S.gl.Clear(GL_COLOR_BUFFER_BIT);
  S.gl.Disable(GL_SCISSOR_TEST);
  S.gl.BindFramebuffer(GL_FRAMEBUFFER, 0);
  S.gl.Finish();
  announce_frame(index, true);
}

// ------------------------------------------------------------------------------------------------------ commands

static void handle_command(char *line) {
  int a = 0, b = 0;
  if (sscanf(line, "size %d %d", &a, &b) == 2) {
    if (a < 1 || b < 1 || a > 16384 || b > 16384) return;
    S.wanted_width = a; S.wanted_height = b;
    if (a != S.width || b != S.height) draw_frame();
  } else if (sscanf(line, "release %d %d", &a, &b) == 2) {
    if ((unsigned)a != S.generation || b < 0 || b >= S.slot_count) return;   // a buffer of a replaced pool
    S.slots[b].busy = false;
    if (S.redraw_wanted) draw_frame();
  } else if (sscanf(line, "visible %d", &a) == 1) {
    bool shown = a != 0;
    if (shown == S.visible) return;
    S.visible = shown;
    if (shown) draw_frame();
  } else if (!strcmp(line, "probe")) {
    draw_probe();
  } else if (!strcmp(line, "redraw")) {
    draw_frame();
  } else if (!strcmp(line, "quit")) {
    S.quitting = true;
  }
}

static bool read_commands(void) {
  static char buffer[4096];
  static size_t used;
  ssize_t count = read(STDIN_FILENO, buffer + used, sizeof buffer - 1 - used);
  if (count == 0) return false;                       // the app is gone
  if (count < 0) return errno == EAGAIN || errno == EINTR;
  used += (size_t)count;
  buffer[used] = 0;
  char *start = buffer, *end;
  while ((end = strchr(start, '\n'))) { *end = 0; handle_command(start); start = end + 1; }
  used = strlen(start);
  memmove(buffer, start, used);
  if (used == sizeof buffer - 1) used = 0;            // one absurdly long line: drop it
  return true;
}

static void set_option(const char *name, const char *value) {
  int result = mpv_set_option_string(S.mpv, name, value);
  if (result < 0) log_line("mpv refuses %s=%s: %s", name, value, mpv_error_string(result));
}

int main(int argc, char **argv) {
  signal(SIGPIPE, SIG_IGN);
  setvbuf(stdout, NULL, _IOLBF, 0);
  const char *render_node = NULL;
  S.memory_directory = "/dev/shm";
  S.mpv = mpv_create();
  if (!S.mpv) { printf("{\"event\":\"fatal\",\"message\":\"mpv_create failed\"}\n"); return 1; }
  set_option("vo", "libmpv");
  set_option("terminal", "no");
  set_option("config", "no");
  set_option("idle", "yes");
  set_option("input-ipc-client", "fd://3");
  for (int index = 1; index < argc; index++) {
    const char *argument = argv[index], *value = index + 1 < argc ? argv[index + 1] : NULL;
    if (!strcmp(argument, "--software")) S.software = true;
    else if (!strcmp(argument, "--render-node") && value) { render_node = value; index++; }
    else if (!strcmp(argument, "--fd-socket") && value) { S.fd_socket = atoi(value); index++; }
    else if (!strcmp(argument, "--memory-directory") && value) { S.memory_directory = value; index++; }
    else if (!strcmp(argument, "--option") && value) {
      char *pair = strdup(value), *equals = strchr(pair, '=');
      if (equals) { *equals = 0; set_option(pair, equals + 1); }
      free(pair);
      index++;
    }
  }
  if (S.fd_socket < 0) S.software = true;   // without the socket the buffers cannot leave this process
  S.wake_fd = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK);
  mpv_request_log_messages(S.mpv, "warn");
  int result = mpv_initialize(S.mpv);
  if (result < 0) { printf("{\"event\":\"fatal\",\"message\":\"mpv_initialize: %s\"}\n", mpv_error_string(result)); return 1; }
  mpv_set_wakeup_callback(S.mpv, on_mpv_wakeup, NULL);

  const char *renderer = "";
  if (!S.software && !gpu_start(render_node)) S.software = true;
  if (!S.software) {
    renderer = (const char *)S.gl.GetString(GL_RENDERER);
    mpv_opengl_init_params gl = { .get_proc_address = load_gl };
    mpv_opengl_drm_params_v2 drm = { .fd = -1, .crtc_id = -1, .connector_id = -1, .atomic_request_ptr = NULL, .render_fd = S.drm_fd };
    int advanced = 1;
    mpv_render_param parameters[] = { { MPV_RENDER_PARAM_API_TYPE, MPV_RENDER_API_TYPE_OPENGL }, { MPV_RENDER_PARAM_OPENGL_INIT_PARAMS, &gl },
      { MPV_RENDER_PARAM_DRM_DISPLAY_V2, &drm }, { MPV_RENDER_PARAM_ADVANCED_CONTROL, &advanced }, { MPV_RENDER_PARAM_INVALID, NULL } };
    result = mpv_render_context_create(&S.render, S.mpv, parameters);
    if (result < 0) { log_line("mpv cannot draw with this GPU: %s", mpv_error_string(result)); S.render = NULL; S.software = true; }
  }
  if (S.software) {
    int advanced = 1;
    mpv_render_param parameters[] = { { MPV_RENDER_PARAM_API_TYPE, MPV_RENDER_API_TYPE_SW }, { MPV_RENDER_PARAM_ADVANCED_CONTROL, &advanced }, { MPV_RENDER_PARAM_INVALID, NULL } };
    result = mpv_render_context_create(&S.render, S.mpv, parameters);
    if (result < 0) { printf("{\"event\":\"fatal\",\"message\":\"mpv_render_context_create: %s\"}\n", mpv_error_string(result)); return 1; }
  }
  mpv_render_context_set_update_callback(S.render, on_mpv_wakeup, NULL);
  if (S.software) {
    mpv_observe_property(S.mpv, 1, "osd-dimensions", MPV_FORMAT_NODE);
    mpv_observe_property(S.mpv, 2, "background-color", MPV_FORMAT_STRING);
  }

  printf("{\"event\":\"ready\",\"mode\":\"%s\",\"mpv\":", S.software ? "software" : "gpu");
  char *version = mpv_get_property_string(S.mpv, "mpv-version");
  json_string(stdout, version);
  mpv_free(version);
  printf(",\"renderer\":");
  json_string(stdout, S.software ? "" : renderer);
  printf("}\n");

  fcntl(STDIN_FILENO, F_SETFL, fcntl(STDIN_FILENO, F_GETFL) | O_NONBLOCK);
  bool alive = true;
  while (alive) {
    struct pollfd watched[2] = { { .fd = STDIN_FILENO, .events = POLLIN }, { .fd = S.wake_fd, .events = POLLIN } };
    if (poll(watched, 2, -1) < 0 && errno != EINTR) break;
    if (watched[1].revents & POLLIN) {
      uint64_t count;
      if (read(S.wake_fd, &count, sizeof count) < 0) { /* nothing pending after all */ }
      if (mpv_render_context_update(S.render) & MPV_RENDER_UPDATE_FRAME) draw_frame();
      for (;;) {
        mpv_event *event = mpv_wait_event(S.mpv, 0);
        if (event->event_id == MPV_EVENT_NONE) break;
        if (event->event_id == MPV_EVENT_SHUTDOWN) alive = false;
        if (event->event_id == MPV_EVENT_LOG_MESSAGE) {
          mpv_event_log_message *message = event->data;
          if (!expected_complaint(message)) fprintf(stderr, "[mpv %s] %s: %s", message->level, message->prefix, message->text);
        }
        if (event->event_id == MPV_EVENT_PROPERTY_CHANGE) {
          mpv_event_property *property = event->data;
          if (event->reply_userdata == 1 && property->format == MPV_FORMAT_NODE) { read_margins(property->data); if (S.redraw_wanted) draw_frame(); }
          if (event->reply_userdata == 2 && property->format == MPV_FORMAT_STRING) read_background(*(char **)property->data);
        }
      }
    }
    if (watched[0].revents & (POLLIN | POLLHUP | POLLERR)) {
      if (!read_commands()) S.quitting = true;
    }
    if (S.quitting) break;
  }

  // A decoder that hangs must not keep the process: the app has stopped listening by now.
  alarm(3);
  mpv_render_context_free(S.render);
  if (S.software) software_free_pool(); else gpu_free_pool();
  mpv_terminate_destroy(S.mpv);
  return 0;
}
