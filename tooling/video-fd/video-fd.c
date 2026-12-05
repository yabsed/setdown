// video-fd: lets Electron's main process receive file descriptors from the video host.
//
// Node has no way to read SCM_RIGHTS from a unix socket, and a dmabuf cannot be reopened through /proc. This addon
// does only that: it makes a socket pair, receives descriptors on one end, and closes descriptors.
// It is plain Node-API, so one build serves every Node and Electron version.
#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#include <node_api.h>

enum { MAX_DESCRIPTORS = 16 };

static napi_value fail(napi_env env, const char *what) {
  char message[160];
  snprintf(message, sizeof message, "%s: %s", what, strerror(errno));
  napi_throw_error(env, NULL, message);
  return NULL;
}

static int32_t descriptor_argument(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value arguments[1];
  int32_t descriptor = -1;
  if (napi_get_cb_info(env, info, &count, arguments, NULL, NULL) != napi_ok || count < 1) return -1;
  if (napi_get_value_int32(env, arguments[0], &descriptor) != napi_ok) return -1;
  return descriptor;
}

// socketPair(): [ours, theirs]. Ours does not block and is not inherited; theirs is handed to the child by spawn.
static napi_value socket_pair(napi_env env, napi_callback_info info) {
  (void)info;
  int pair[2];
  if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, pair) < 0) return fail(env, "socketpair");
  napi_value result, ours, theirs;
  napi_create_array_with_length(env, 2, &result);
  napi_create_int32(env, pair[0], &ours);
  napi_create_int32(env, pair[1], &theirs);
  napi_set_element(env, result, 0, ours);
  napi_set_element(env, result, 1, theirs);
  return result;
}

// receive(descriptor): the descriptors of one message as an array, or null when no message is waiting.
static napi_value receive(napi_env env, napi_callback_info info) {
  int32_t descriptor = descriptor_argument(env, info);
  if (descriptor < 0) { napi_throw_type_error(env, NULL, "receive needs a descriptor"); return NULL; }
  char byte[16];
  struct iovec part = { .iov_base = byte, .iov_len = sizeof byte };
  union { struct cmsghdr header; char space[CMSG_SPACE(sizeof(int) * MAX_DESCRIPTORS)]; } control;
  struct msghdr message = { .msg_iov = &part, .msg_iovlen = 1, .msg_control = control.space, .msg_controllen = sizeof control.space };
  ssize_t count;
  do count = recvmsg(descriptor, &message, MSG_DONTWAIT | MSG_CMSG_CLOEXEC); while (count < 0 && errno == EINTR);
  napi_value result;
  if (count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) { napi_get_null(env, &result); return result; }
  if (count < 0) return fail(env, "recvmsg");
  napi_create_array(env, &result);
  uint32_t index = 0;
  for (struct cmsghdr *header = CMSG_FIRSTHDR(&message); header; header = CMSG_NXTHDR(&message, header)) {
    if (header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS) continue;
    size_t descriptors = (header->cmsg_len - CMSG_LEN(0)) / sizeof(int);
    for (size_t position = 0; position < descriptors; position++) {
      int received;
      memcpy(&received, CMSG_DATA(header) + position * sizeof(int), sizeof(int));
      napi_value value;
      napi_create_int32(env, received, &value);
      napi_set_element(env, result, index++, value);
    }
  }
  return result;
}

static napi_value close_descriptor(napi_env env, napi_callback_info info) {
  int32_t descriptor = descriptor_argument(env, info);
  if (descriptor >= 0) close(descriptor);
  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
    { "socketPair", NULL, socket_pair, NULL, NULL, NULL, napi_enumerable, NULL },
    { "receive", NULL, receive, NULL, NULL, NULL, napi_enumerable, NULL },
    { "close", NULL, close_descriptor, NULL, NULL, NULL, napi_enumerable, NULL },
  };
  napi_define_properties(env, exports, sizeof properties / sizeof properties[0], properties);
  return exports;
}
