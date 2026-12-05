# Setdown 동영상 플레이어 구현 계획

작성일: 2026-12-05 · 계획 보고서(구현 전에 썼다) · 기준 `93d6c28` · 같은 날 네 단계를 전부 구현했다. 결과는 바로 아래 "구현 결과"에 있다 · 커밋은 하지 않았다

요청은 "동영상 뷰어를 VLC만큼 강하게"이고 요구는 둘이다. 여러 형식을 재생할 것, 한국어 SMI 자막을 지원할 것. 그 뒤에 조건 세 가지가 붙었다. libmpv는 사용자가 아무것도 설치하지 않아도 돌아가야 한다. Linux부터 한다. 화면은 직접 설계하지 말고 간결한 기존 오픈소스 프로그램에서 가져온다.

이 문서는 그 조건으로 무엇을 어떻게 만들지 적은 계획이다. "결론"부터 아래는 구현 전에 쓴 그대로 두었다. 계획을 세울 때의 실험은 전부 보이지 않는 화면(`with-isolated-display.sh`)에서 했고, 실험 파일과 결과는 `probes/`에 있다(부록 A).

## 구현 결과

계획을 낸 뒤 "네 단계로 나누지 말고 이 작업이 끝났을 때 전부 구현되어 있게 하라"는 지시를 받았다. 정할 것 세 가지(1.2절)는 권장안대로 갔다. 아래는 그 결과다. 코드가 지키는 내용은 `docs/contracts/reading-surfaces.md`의 "Video player — 2026-12-05" 절에 영어로 적어 두었다.

### 들어간 것

| 단계 | 내용 | 상태 |
| --- | --- | --- |
| 1 | Cine의 조작 줄, 탐색 바, 음량, ⚙, 숨김 규칙, 키보드 표, 마우스, 전체 화면. 같은 폴더의 이전·다음. SMI 파서(CP949, 언어별 트랙), SRT·VTT, 자막 찾기 | 됨 |
| 2 | `libmpv.so.2` 컨테이너 빌드(mpv 0.42.0 + FFmpeg·libass·libplacebo 정적), 도우미 `setdown-video-host`, GPU 버퍼 경로와 복사 경로, 자가 진단, 음성·챕터 메뉴, ⚙의 나머지 줄, 프레임 넘기기, A-B 반복, 스크린샷, 동영상 확장자 30개 | 됨 |
| 3 | 도우미가 죽으면 알리고 다시 시작. 파일 연결(`install:linux`이 동영상 형식의 기본 앱을 Setdown으로 둔다), `NOTICE`·`SOURCES.txt`·라이선스 글, `asarUnpack` 포장 | 됨. NVIDIA와 패키지별 설치 확인은 못 했다(아래) |
| 4 | 설정 창(Cine의 Preferences), 탐색 바 썸네일, 미디어 키(MPRIS), 그림과 동영상을 섞어 넘기기 | 됨 |
| 4 | Windows와 macOS의 mpv 엔진 | 안 됨. 이 컴퓨터에서 빌드할 수도 돌려 볼 수도 없다. 두 운영체제에서는 같은 화면이 `<video>` 엔진으로 돈다 |

4단계에서 만든 것을 조금 더 적는다.

- **설정 창.** 영상의 오른쪽 클릭 메뉴에 `Preferences`가 있다. 줄은 Cine의 것이다: Seek Bar Thumbnail, Normalize Volume, Hardware Acceleration, Subtitle Color, Subtitle Background(색 포함), Subtitle Font(이 컴퓨터의 글꼴 목록), Subtitle Scale, Primary Click, Secondary Click, Preferred Subtitle Languages, Preferred Audio Languages. 바꾸면 열려 있는 동영상에 바로 반영되고, 다시 켜도 남아 있다. Cine의 창·세션·설정 폴더에 관한 줄은 없다.
- **자막 모양.** 이제 Cine의 값 그대로다. 글자 테두리는 71% 검정, 그림자는 0.6, 상자를 켜면 고른 색의 반투명 상자가 줄 뒤에 깔린다. 상자의 투명도는 Cine의 기본값으로 고정이다(HTML 색 입력에는 투명도가 없다).
- **탐색 바 썸네일.** Cine처럼 기본값은 꺼짐이다. 켜면 탐색 바에 포인터를 처음 올릴 때 그 탭에 두 번째 도우미가 뜬다. 소리와 자막 없이, 키 프레임만 읽어서 Cine의 크기(가로 영상 200폭, 세로 영상 168높이)로 그린다. 재생 중인 영상은 움직이지 않는다. 스위치를 끄거나 탭을 닫거나 탭이 가려지면 그 도우미는 끝난다.
- **미디어 키.** 동영상이 열려 있는 동안 Setdown이 세션 버스에 MPRIS 재생기로 나타난다(`org.mpris.MediaPlayer2.setdown.instance<pid>`). 키보드의 재생/일시정지·다음·이전 키, GNOME 상단의 미디어 조작, 잠금 화면이 여기에 말을 건다. 인터페이스는 Cine의 `mpris.py`를 따랐고, 시스템 Python(PyGObject)으로 도는 작은 도우미가 맡는다. 그 Python이 없으면 재생기는 그대로 돌고 데스크톱에만 보이지 않는다.
- **섞어 넘기기.** 그림 뷰어와 동영상 플레이어가 폴더의 그림과 동영상을 한 목록으로 넘긴다. gThumb이 브라우저에 보이는 파일 전부를 넘기면서 형식에 맞는 뷰어를 고르는 것과 같다. 탭은 하나로 유지되고, 전체 화면은 그림에서 동영상으로 넘어가도 풀리지 않는다. 슬라이드쇼는 그림만 보여 주고 동영상은 건너뛴다.

### 계획과 달라진 것

| 계획 | 실제 | 이유 |
| --- | --- | --- |
| 도우미를 Rust로 쓰고 libmpv·EGL·GBM을 `dlopen`으로 연다(5.1절) | C 파일 하나(`tooling/video-host/video-host.c`)이고 libmpv에 직접 링크한다 | libmpv의 렌더 API가 C 헤더이고 도우미가 하는 일이 그 호출들뿐이다. 도우미가 뜨지 못하면 `<video>`로 내려가는 것은 계획과 같다 |
| `libmpv.so.2`는 18–25 MiB(6절) | 33.8 MiB | 디코더를 빼지 않았다. HEVC, AC-3, DTS, AV1(dav1d)이 다 들어 있다 |
| SMI를 `sub-add memory://`로 넘긴다(7.4절) | 언어별 임시 SRT 파일 | 위험 6번에서 예상한 대로다. 분량 제한을 신경 쓸 필요가 없다 |
| 좌우·상하 뒤집기는 mpv 필터 | GPU 경로에서는 Cine의 셰이더 둘, 복사 경로에서는 필터 | 필터는 GPU에서 디코딩한 프레임을 건드리지 못한다 |
| 회전은 mpv가 한다 | 복사 경로에서는 메인이 필터를 끝에 붙인다 | mpv의 소프트웨어 렌더러는 회전을 하지 않는다. 세로로 찍은 휴대폰 영상이 누워 나왔다 |
| Previous/Next는 폴더의 동영상만(4.11절 4번) | 폴더의 그림과 동영상 | 4단계의 "섞어 넘기기"를 넣었다 |
| 선호 음성 언어는 다루지 않음 | 설정 창에 있다. 비워 두면 파일이 정한 대로 | Cine의 설정 창에 있는 줄이다 |

### 어떻게 확인했나

전부 보이지 않는 화면에서 실제 Electron으로 돌렸다. 테스트 창은 데스크톱에 뜨지 않았고 소리 장치도 열지 않았다.

- 단위 테스트: 320개 파일, 3010개. 전부 통과.
- 실제 앱 테스트(복사 경로, 기본 Xvfb): `media/video-player.spec.ts` 11개와 `media/video-reader.spec.ts` 3개. 조작과 키, CP949 SMI의 두 언어, AVI와 10비트 HEVC+AC-3, 뒤집기와 회전(픽셀로), 스크린샷, 자막 추가, 도우미 강제 종료 후 재시작, 요청하지 않은 영상은 멈춰서 대기, 세로 영상, 미디어 키(숨은 세션 버스에 `gdbus`로 호출), 설정 창의 모든 줄(화면에 그려진 픽셀과 재시작 뒤의 값으로), 썸네일(크기, 두 위치의 서로 다른 그림, 세로 영상, 두 번째 도우미가 뜨고 사라짐), 그림–동영상–그림 폴더를 한 탭에서 전체 화면과 슬라이드쇼로 넘기기, `<video>` 엔진에서 설정 창이 보여 주는 줄과 그 자막 모양.
- 실제 GPU 경로(`SETDOWN_TEST_DISPLAY=xwayland`, 이 컴퓨터의 AMD GPU): `test/wayland/video-gpu.spec.ts` 4개. GPU 버퍼가 바로 선 채 제 색으로 나오는지, 크기 변경, 자막, 셰이더 뒤집기와 회전, 하드웨어 디코딩 스위치(vaapi가 꺼졌다 켜진다), 같은 순서를 복사 경로로 강제했을 때, 영상이 이미 열린 뒤에 자가 진단이 실패했을 때, 멈춘 영상 밑에서 Chromium의 GPU 프로세스를 죽였을 때.
- NVIDIA. 이 노트북에는 AMD 내장 GPU 말고 NVIDIA RTX 3050도 있다(드라이버 620.73.04). GNOME의 "외장 그래픽 카드로 실행"이 넣는 환경 변수로 Chromium이 NVIDIA에서 그리게 하고 같은 GPU 테스트 4개를 돌렸다. 전부 통과. 이 드라이버에서는 Chromium이 도우미의 버퍼를 받아 놓고 보여 주지 못한다. 자가 진단이 그것을 잡아내고 복사 경로로 내려간다. 처음 돌렸을 때는 버그가 둘 나왔고 고쳤다(아래 "NVIDIA에서 나온 버그 둘").
- 미리보기 성능 계약 게이트(`npm run test:preview-contract`의 세 단계를 최종 코드로): 단위 단계 173개 파일 1726개와 노드 테스트 26개 통과, 빌드(타입 검사와 svelte-check 포함) 통과, 실제 Electron 단계 511개 전부 통과(31.4분).
- 포장한 앱(`electron-builder --linux dir`)을 테스트 도구 없이 띄웠다. 실제 영상과 CP949 SMI 자막이 나왔다. 세션 버스에 `org.mpris.MediaPlayer2.setdown.instance<pid>`가 떴고 `PlayPause` 호출에 상태가 `Playing`에서 `Paused`로 바뀌었다. 도우미와 MPRIS 도우미는 `app.asar.unpacked` 아래에서 떴고, 앱을 끈 뒤에는 둘 다 남지 않았다.
- 눈으로도 봤다. 설정 창, 상자 자막, 썸네일을 숨은 화면에서 캡처해 확인했다(복사 경로와 GPU 경로 둘 다).

### NVIDIA에서 나온 버그 둘

둘 다 "영상이 이미 열린 뒤에 자가 진단이 실패하는" 경우에만 나온다. AMD와 Xvfb에서는 진단이 영상보다 먼저 끝나서 보이지 않았다.

- **멈춘 영상이 검게 남았다.** 진단용 그림을 그리는 순간 Chromium이 그 탭의 캔버스를 잃었다가 1초쯤 뒤에 빈 채로 돌려준다. 재생 중이면 다음 그림이 덮어서 모르고 지나가지만, 그 사이에 일시정지를 누르면 검은 화면이 남았다. 이제 캔버스를 돌려받으면 페이지가 엔진에 그림을 한 번 더 달라고 한다. GPU 프로세스가 죽었다 살아날 때도 같은 일이 일어나므로 그 경우도 같이 고쳐졌다. 진단 결과가 나오기 전에는 영상 그림을 GPU 경로로 보내지 않게도 했다.
- **도우미를 바꾸는 0.3초 사이에 누른 키가 사라질 수 있었다.** 그 사이에 온 키와 명령은 이제 새 도우미가 영상을 연 뒤에 순서대로 들어간다. 영상 위치와 일시정지 여부는 바뀌기 전 도우미에게 직접 물어서 넘긴다. 떠나는 도우미에 자막 파일을 추가하려다 나던 오류 메시지도 없앴다.

게이트 중간에 `language/language-registry.spec.ts`의 테스트 하나가 한 번 실패했다. 언어 도구가 앱 시작 직후 5초 안에 준비되지 않은 것이고(혼자 돌리면 6번 중 6번 통과), 같은 폴더의 다른 테스트들이 첫 시작에 주는 25초를 이 테스트의 두 군데에도 주었다. 동영상 변경과는 관계가 없다.

### 하지 못했거나 확인하지 못한 것

- Windows와 macOS의 mpv 엔진. 위에 적었다.
- NVIDIA GPU만 있는 컴퓨터, 그리고 Wayland 창으로 직접 뜨는 NVIDIA. 확인한 것은 "AMD가 기본이고 NVIDIA가 두 번째인 노트북에서 X11로 NVIDIA에 그리게 한 경우"다. NVIDIA에서는 그림을 복사하므로 4K 60장 영상에서 GPU 경로보다 느릴 수 있다. 재 보지 않았다.
- deb, rpm, AppImage를 깨끗한 컨테이너에 설치해 띄우는 확인. 포장 전의 디렉터리 형태만 봤다.
- 1080p 60장짜리 실제 영상에서 버린 프레임 수를 재는 일(2단계의 끝 기준 중 하나)과 3.2절의 32개 파일을 엔진으로 다시 훑는 일. 테스트에 든 형식과 실제 영상 몇 개로만 확인했다.
- 소리만 든 파일(mp3 등)은 플레이어로 열지 않는다.
- 탭 확대를 100%보다 키우면 자막이 화면 밖으로 나갈 수 있다.
- 창을 둘 이상 띄웠을 때 한 창에서 바꾼 설정을 다른 창이 바로 따라가는 코드는 넣었지만 시험하지 않았다.

## 결론

1. **화면은 Cine 하나를 기준으로 삼는다.** Cine(`vendor/cine`, GPL-3.0)는 libmpv로 만든 GNOME 재생기다. 우리가 쓰기로 한 엔진과 같아서, 화면의 버튼과 단축키 하나하나가 mpv 명령 한 줄에 그대로 대응한다. 자막 선택, 음성 선택, 자막 싱크 조절이 이미 화면에 있다. 처음에는 gThumb의 동영상 뷰어를 기준으로 잡았는데, 거기에는 자막과 음성 트랙 화면이 없어서 다른 프로젝트 둘을 섞어야 했다. 섞는 순간 그것은 내 설계가 된다. 그래서 바꿨다(4.1절).
2. **엔진은 libmpv이고 앱 안에 넣어 배포한다.** FFmpeg, libass, libplacebo를 안에 정적으로 넣은 `libmpv.so.2` 파일 하나를 직접 빌드해서 싣는다. 사용자가 설치할 것은 없다. 크기는 압축 전 18–25 MiB로 추정한다(6절).
3. **libmpv는 별도 도우미 프로세스에서 돈다.** 깨진 동영상이 디코더를 죽여도 편집 중인 문서가 있는 앱은 살아 있어야 하기 때문이다. 도우미가 그린 화면은 GPU 버퍼(dmabuf)째로 Electron에 넘어가 복사 없이 표시된다. 이 경로를 이 컴퓨터에서 재 봤다. 1080p와 4K 모두 초당 60장을 10초 동안 한 장도 빠뜨리지 않고 전달했고, 전달 한 번에 걸린 시간은 중앙값 0.8 ms였다(5.2절).
4. **SMI는 Setdown이 직접 읽는다.** mpv에 맡기면 FFmpeg가 읽는데, 실제 SMI 파일 24개로 재 보니 한국어와 영어가 함께 든 파일 6개에서 두 언어가 한 트랙으로 합쳐지고 길이 0인 자막이 52개 나왔다. 언어를 고를 수 없다. Setdown이 읽어서 언어별 트랙으로 나눈 뒤 mpv에 넘기면, 화면에 그리는 일은 여전히 mpv가 하므로 싱크 조절과 크기 조절이 그대로 동작한다(7절).
5. **지금 Setdown이 여는 동영상은 `.mp4`와 `.webm`뿐이다.** 내장 `<video>`에 합성 동영상 32개를 넣어 보니 10개만 온전히 재생됐다. 6개는 화면이나 소리 한쪽이 없었고 16개는 열리지 않았다(3.2절).
6. **만드는 순서는 네 단계다.** 1단계는 네이티브 코드 없이 Cine 화면과 SMI를 지금의 `<video>` 위에 올린다. 화면을 먼저 눈으로 확인할 수 있고, Windows와 macOS에도 바로 들어간다. 2단계에서 libmpv 엔진을 같은 화면 밑에 끼운다(9절).
7. **확인하지 못한 것이 있다.** NVIDIA 전용 드라이버에서의 GPU 경로, GPU가 없을 때 쓰는 대체 경로의 속도, libmpv 정적 빌드의 실제 수행. 셋 다 계획에 대체 수단이나 확인 단계를 넣었다(11절).

정해 주면 좋은 것이 세 가지 있다. 정하지 않으면 권장안으로 간다(1.2절).

## 1. 정해진 것과 정할 것

### 1.1 이미 정해진 것

| 정한 것 | 근거 |
| --- | --- |
| 여러 형식을 재생한다. 한국어 SMI 자막을 지원한다. | 첫 요청 |
| libmpv는 앱에 넣는다. 사용자가 설치하거나 설정할 것이 없어야 한다. | "곰플레이어나 팟플레이어 설치하는 사람 중에 그런 지식이 있는 사람이 어디 있겠니" |
| Linux부터 한다. | 같은 답 |
| 화면은 간결한 기존 프로젝트에서 가져온다. 직접 설계하지 않는다. | 세 번째 요청. 그림 뷰어를 gThumb에서 가져온 것과 같은 방식 |
| 화면 기준은 Cine다. | "그냥 Cine 같은 것도 있는데"라는 지적. 확인해 보니 더 맞았다(4.1절) |

### 1.2 정할 것

| # | 질문 | 권장 | 이유 |
| --- | --- | --- | --- |
| 1 | 영상을 클릭하면 무슨 일이 일어나는가 | 왼쪽 클릭은 재생/일시정지, 오른쪽 클릭은 메뉴 | Cine의 기본값은 왼쪽 클릭에 아무 일도 없고 오른쪽 클릭이 재생/일시정지다. 둘 다 Cine 설정에 있는 선택지인데, Setdown의 다른 화면은 전부 오른쪽 클릭이 메뉴다(4.8절). |
| 2 | 무엇부터 만드는가 | 화면과 SMI 먼저, 엔진은 그다음 | 화면은 눈으로 봐야 판단이 되므로 일찍 보여 주는 편이 낫다. 엔진은 네이티브 빌드가 끼어서 오래 걸린다(9절). |
| 3 | HEVC, AC-3, DTS 같은 디코더를 실어 배포해도 되는가 | 싣는다 | 이 형식들이 빠지면 "여러 형식"이라는 목표가 서지 않는다. 다만 일부 국가에서 특허가 걸려 있다. H.264와 AAC는 Electron이 이미 싣고 있어서 지금도 배포 중이다(6.6절). |

## 2. 참고 저장소

전부 얕게 받은 서브모듈이다. `.gitmodules`에 `shallow = true`로 적었고 스테이징만 했다.

| 경로 | 커밋 | 라이선스 | 쓰임 |
| --- | --- | --- | --- |
| `vendor/cine` | `c64f7bf` (v1.9.3) | GPL-3.0 | **화면의 기준.** 배치, 이름, 기본값, 단축키, 숨김 규칙, mpv 옵션 |
| `vendor/mpv` | `97f1d50` (0.42-dev) | GPL-2.0+ | 엔진. 렌더 API 헤더, 명령과 속성 문서, 빌드 옵션 |
| `vendor/ffmpeg` | `17aea36` | GPL/LGPL | 디코더와 컨테이너. SAMI 디코더가 무엇을 못 하는지 확인 |
| `vendor/electron-libmpv` | `d8c01a4` | MIT | 도우미 프로세스와 dmabuf 경로의 코드 예. 의존성으로 쓰지 않는다 |
| `vendor/bomi` | `3da7c66` | GPL-2.0+ | SAMI 파서. 클래스를 언어 트랙으로 나누는 방법 |
| `vendor/vlc` | `fc486fd` | GPL-2.0+ | SAMI 파서 대조. 태그를 전부 버리고 클래스를 무시한다는 것을 확인 |
| `vendor/gthumb` | (기존) | GPL-2.0+ | 그림 뷰어의 기준. 동영상에는 쓰지 않는다(4.1절) |

`vendor/showtime`과 `vendor/celluloid`는 이번 작업 중에 추가했다가 뺐다. 기준을 Cine로 바꾸면서 쓰임이 없어졌다. Showtime은 GStreamer 기반이고, Celluloid가 보여 주는 것은 Cine가 전부 보여 준다.

`electron-libmpv`에 대해 덧붙인다. 별 6개짜리 저장소이고 공유 텍스처 경로는 2026-11-20에 들어갔다. `example/` 폴더는 옛 API를 써서 지금 코드와 맞지 않는다. 읽고 배울 코드이지 가져다 붙일 부품이 아니다.

## 3. 지금 상태

### 3.1 코드

지금의 동영상 화면은 Chromium의 `<video controls>` 하나다.

- `renderer/video/VideoSurface.svelte`는 63줄이다. 파일 이름만 있는 머리줄과 `<video>`가 전부다. 키보드 처리, 우클릭 메뉴, 전체 화면, 자막이 없다.
- 여는 확장자는 `core/document/document-profile.ts:14`의 `VIDEO_EXTENSIONS = ['mp4', 'webm']`이다. `.mkv`, `.mov`, `.avi`는 같은 파일 45–50행의 `BINARY` 목록에 들어 있어서 텍스트로도 동영상으로도 열리지 않는다.
- 바이트는 `main/main.ts:183-205`의 `videoResponse()`가 `marktex-resource://` 주소로 Range 요청에 답하며 흘려 준다.
- 기억하는 것은 재생 위치 하나다(`core/reading/reading-position.ts`의 `VideoReadingPosition`).
- 확대는 탭별 값(`zoomState.tabs[tabId]`)을 CSS `scale()`로 적용한다. 100%를 넘기면 잘리기만 하고 옮겨 볼 수는 없다.
- 탭이 가려져도 재생은 계속된다(`renderer/workspace/media-cache.ts:50-54`의 주석).

### 3.2 형식 실측

Electron 45.3.3(Chromium 156)의 `<video>`에 ffmpeg로 만든 합성 동영상 32개를 넣었다. 보이지 않는 Xvfb 화면이고 소프트웨어 GL이다.

| 결과 | 수 | 무엇 |
| --- | --- | --- |
| 화면과 소리 모두 재생 | 10 | mp4·mov·mkv·webm 안의 H.264(8비트, 10비트), VP8, VP9, AV1에 AAC·MP3·Opus·Vorbis·FLAC |
| 화면이 없음 | 4 | mp4의 HEVC, mkv의 MPEG-4 ASP(옛 DivX/Xvid), mov의 ProRes, ogv의 Theora |
| 소리가 없음 | 2 | mp4의 AC-3, mkv의 DTS |
| 열리지 않음 | 16 | avi 3, flv 2, ts 2, m2ts, mpg 2, vob, wmv, rm, 3gp, mkv의 HEVC+AC-3, mkv의 HEVC 10비트+E-AC-3 |

한국에서 흔한 파일로 옮기면 이렇다. 옛 avi(DivX/Xvid), 방송 녹화 ts, DVD에서 뽑은 mpg와 vob, 요즘의 HEVC mkv가 전부 열리지 않거나 화면이 없다. 실제 GPU가 있으면 HEVC는 달라질 수 있는데 그 경우는 재지 않았다.

### 3.3 SMI 실측

GitHub에서 실제 SMI 파일 24개를 모았다. `<SYNC>` 태그가 23,741개다. 출처 목록은 `probes/smi-github-search.tsv`에 있다.

| 파일에 나타나는 것 | 파일 수 (24개 중) |
| --- | --- |
| `<STYLE>`에 클래스와 언어가 선언돼 있음 | 24 |
| 빈 자막을 `<P>&nbsp;`로 적음 | 23 |
| `<font color>` 사용 | 13 |
| UTF-8 BOM | 9 |
| 색을 이름으로 적음(`yellow`) | 9 |
| 색을 `#` 없이 적음(`color=ffff00`) | 7 |
| **언어 클래스가 둘 이상** | **6** |
| `<BODY>` 안에 주석 | 5 |
| SYNC가 시간 순서가 아님 | 4 |
| 빈 자막에 `&nbsp;`도 없음 | 3 |
| 선언하지 않은 클래스를 사용 | 2 |
| 잘못된 주석 시작 `<--` | 2 |
| `<ruby>` 사용 | 1 |
| `</SYNC>` 또는 `</P>`로 닫음 | 0 |

닫는 태그를 쓴 파일이 하나도 없다. SMI는 HTML처럼 생겼지만 HTML 파서나 XML 파서로는 읽을 수 없다는 뜻이다.

같은 24개를 FFmpeg 9.0.2에 넣었다. mpv도 SMI를 FFmpeg로 읽는다(`vendor/mpv/demux/demux_lavf.c:214`).

| | 파일 | 글자가 있는 문단 | FFmpeg가 낸 자막 | 길이 0 |
| --- | --- | --- | --- | --- |
| 언어가 하나인 파일 | 18 | 10,381 | 11,588 | 0 |
| 언어가 둘 이상인 파일 | 6 | 3,473 | 3,467 | 52 |

언어가 하나면 FFmpeg로 충분하다. 자막 수가 문단보다 많은 것은 공백만 있는 문단을 빈 자막으로 내기 때문이고 화면에는 영향이 없다.

언어가 둘 이상이면 문제가 생긴다. FFmpeg는 클래스를 보지 않고 모든 문단을 한 트랙에 넣는다. 한국어 블록 뒤에 영어 블록이 오는 파일(`ouatic3.smi`: KRCC 2,298줄 뒤에 ENCC 2,744줄)에서는 시간이 뒤로 돌아가는 자리에서 길이 0인 자막이 나온다. 사용자가 보는 결과는 한국어만 볼 수도 영어만 볼 수도 없다는 것이다.

인코딩도 쟀다. CP949로 저장한 파일을 FFmpeg에 그대로 넣으면 `Invalid UTF-8`로 실패하고 `-sub_charenc cp949`를 줘야 읽는다. GitHub 검색은 UTF-8 파일만 돌려줘서, CP949 시험에는 실제 자막을 CP949로 다시 저장한 파일을 썼다.

다른 재생기도 대조했다. VLC의 `ParseSami`(`vendor/vlc/modules/demux/subtitle.c`)는 태그를 전부 지우고 클래스를 무시한다. bomi의 `SamiParser`(`vendor/bomi/src/bomi/subtitle/subtitle_parser_p.cpp`)만 클래스를 언어 트랙으로 나눈다. 곰플레이어와 팟플레이어가 SMI에서 "한국어 / 영어"를 고르게 해 주는 것과 같은 동작이다.

## 4. 화면: Cine를 기준으로

### 4.1 왜 Cine인가

| | Cine | gThumb의 동영상 뷰어 | Showtime | Celluloid |
| --- | --- | --- | --- | --- |
| 엔진 | **libmpv** | GStreamer | GStreamer | libmpv |
| 자막 트랙 고르기 | 있음 | 없음 | 있음 | 있음 |
| 음성 트랙 고르기 | 있음 | 없음 | 있음 | 있음 |
| 자막 싱크 조절 | 있음(화면과 키) | 없음 | 없음 | 키만 |
| 조작 화면 | 영상 위에 뜨는 한 줄 | 영상 위에 뜨는 한 줄 | 영상 위에 뜨는 여러 덩어리 | 창 아래에 고정된 막대 |
| 유지 상태 | v1.9.3, 2026-12-04 커밋 | 유지 중 | 유지 중 | 유지 중 |

엔진이 같다는 점이 결정적이다. Cine의 단축키 표는 mpv의 `input.conf` 문법으로 적혀 있다(`vendor/cine/src/shortcuts.py:27-93`). `LEFT seek -5`, `. add sub-delay +0.1` 같은 줄이다. 우리 도우미 프로세스도 libmpv이므로 이 표를 거의 그대로 mpv에 넣으면 된다. gThumb이나 Showtime을 기준으로 삼으면 GStreamer용 동작을 mpv 명령으로 옮기는 일이 전부 내 판단이 된다.

gThumb의 동영상 뷰어도 읽었다(`vendor/gthumb/data/ui/video-viewer.ui`, `src/Ext/Video/VideoViewer.vala` 939줄 전체). 배치는 간결하지만 자막과 음성 트랙이 없고, 화살표 키가 다른 재생기와 다르다. 좌우는 이전·다음 파일이고 위아래가 탐색이다. 사진 정리 프로그램에 딸린 뷰어라서 그렇다. 그래서 동영상에는 쓰지 않는다.

### 4.2 화면 구성

Cine의 화면은 영상 하나와 그 위에 뜨는 조작 줄 하나다(`vendor/cine/screenshots/video.png`, `src/window.blp`).

```
┌────────────────────────────────────────────────────────────────────────┐
│  탭 줄과 주소창 (Setdown 셸. 지금 그대로)                                │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│                                                                        │
│                              영 상                                     │
│                                                                        │
│                       (자막은 영상 안에 그려진다)                         │
│                                                                        │
│                               ┌──────┐                                 │
│                               │ 0:15 │  ← 탐색 바 위에 뜨는 시각         │
│   ⏮  ⏯  ⏭  🔊  자막  음성                         A-B  반복  ⚙  ⛶     │
│   ━━━━━━━━━━━━━━━━━━━━━━●──────────────────────────  0:15 │ 0:30      │
└────────────────────────────────────────────────────────────────────────┘
```

Cine의 윗줄(`Open ▾`, 제목, `☰`, `✕`)은 가져오지 않는다. 그 일은 Setdown의 탭 줄, 주소창, 앱 메뉴가 이미 한다. 지금 `VideoSurface`에 있는 파일 이름 머리줄도 없앤다. 탭이 이름을 보여 주고 있다. 영상이 탭 영역 전체를 쓴다.

조작 줄 뒤에는 Cine처럼 어두운 그라데이션을 깐다(`src/style.css:57-66`: 아래쪽 90% 지점에서 검정 24%, 100% 지점에서 43%). 아이콘은 흰색이다. 영상 내용 위에 떠야 하므로 테마 색을 쓰면 밝은 테마에서 보이지 않는다.

### 4.3 조작 줄의 버튼

왼쪽부터 순서대로다. 줄 번호는 `vendor/cine/src/window.blp`다.

| Cine | 줄 | Setdown | mpv 명령 또는 속성 |
| --- | --- | --- | --- |
| Previous | 174 | 같은 폴더의 이전 동영상 | 없음. Setdown의 폴더 순서를 쓴다 |
| Play/Pause | 185 | 그대로 | `cycle pause` |
| Next | 197 | 같은 폴더의 다음 동영상 | 없음 |
| Volume. 누르면 음소거 버튼과 0–130 슬라이더 | 209–248 | 그대로. 100에 눈금 | `volume`, `mute` |
| Subtitles. 누르면 자막 메뉴 | 250 | 그대로(4.5절) | `sid`, `sub-add` |
| Audio. 누르면 음성 메뉴 | 265 | 그대로 | `aid`, `audio-add` |
| Video. 영상 트랙이 둘 이상일 때만 보임 | 280 | 그대로 | `vid` |
| Chapters. 챕터가 있을 때만 보임 | 294 | 그대로 | `chapter` |
| Shuffle Playlist | 314 | **없음** | |
| Set/Clear A-B Loop Points | 327 | 그대로 | `ab-loop` |
| Loop. 꺼짐, 목록 반복, 파일 반복을 돈다 | 339 | 꺼짐과 파일 반복 둘만 | `loop-file` |
| Playlist | 361 | **없음** | |
| Options ⚙ | 364 | 그대로(4.6절) | |
| Fullscreen | 366 | 그대로 | Setdown 창 전체 화면 |

Shuffle과 Playlist를 빼는 이유는 Setdown에 재생 목록이라는 개념이 없기 때문이다. 탭 하나가 파일 하나다. Cine는 파일을 열면 같은 폴더의 동영상으로 목록을 자동으로 만든다(`window.py:176`의 `autocreate_playlist="filter"`). 그래서 Cine의 Previous와 Next는 사실상 폴더의 이전·다음 파일이다. Setdown에서도 같은 일을 하되, 순서는 그림 뷰어가 쓰는 규칙(`core/image/image-siblings.ts`의 `siblingOrder`: 폴더 탭의 정렬, 없으면 탐색기의 정렬, 없으면 이름순)을 쓴다. 그림 뷰어와 동영상에서 "다음 파일"이 같은 순서여야 하기 때문이다.

Previous와 Next는 탭 안에서 파일을 바꾼다. 그림 뷰어의 `imageNavigate`와 같은 방식이다.

### 4.4 탐색 바와 시각

`window.blp:386-440`, `window.py:1011-1135`, `1289-1311`에서 가져온다.

- 탐색 바를 누르고 있는 동안은 재생을 멈추고, 끄는 대로 `seek <초> absolute`를 보내고, 놓으면 다시 재생한다.
- 포인터를 올리면 그 자리의 시각이 바 위에 뜬다. 챕터가 있으면 `0:15 ‐ 챕터 이름`으로 뜬다.
- 챕터 시작 지점마다 바 위에 눈금을 찍는다. A-B 반복 지점은 바 아래에 찍는다.
- 바 위에서 휠을 굴리면 한 칸에 10초 움직인다.
- 오른쪽에 `지난 시간 │ 전체 시간`을 적는다. 지난 시간을 누르면 남은 시간(`−0:15`)과 번갈아 바뀌고, 그 선택을 기억한다.
- 시각 표기는 `utils.py:281-296`의 `format_time`과 같다. 한 시간 미만은 `분:초`, 그 이상은 `시:분:초`다.
- 미리보기 썸네일은 Cine에서 설정으로 켜는 기능이고 기본값이 꺼짐이다(`gschema`의 `thumbnail-preview`). 4단계로 미룬다. Cine는 썸네일용 mpv를 하나 더 띄운다(`mpv_gl_area.py:107-141`).

### 4.5 자막 메뉴와 음성 메뉴

`window.py:648-707`에서 가져온다.

자막 메뉴:

```
Add Subtitle Track          ← 굵게. 파일 고르는 창을 연다
None
한국어 ‣ ko                 ← SMI의 KRCC
English ‣ en                ← SMI의 ENCC
Korean ‣ kor                ← mkv 안에 든 자막
```

음성 메뉴도 같은 모양이다. 첫 줄이 `Add Audio Track`이고 그다음이 `None`이다.

트랙 이름은 Cine의 규칙을 따른다. 제목이 있으면 제목, 없으면 언어 코드에서 푼 언어 이름을 쓰고, 뒤에 `‣ 언어 코드`를 붙인다. 둘 다 없으면 `Track 3`이다. 언어 코드 `und`는 없는 것으로 본다.

SMI에서 나온 트랙도 여기에 같은 줄로 들어간다. 사용자 눈에는 SMI의 한국어와 mkv 안의 한국어 자막이 구별되지 않는다. 그게 맞다.

자막 파일을 영상 위로 끌어다 놓으면 자막으로 추가된다(`window.py:1436-1439`).

### 4.6 ⚙ 옵션

`options.blp`와 `options.py:221-416`에서 가져온다. 모든 줄이 같은 모양이다. 왼쪽에 되돌리기 화살표, 이름, 값, 오른쪽에 `−`와 `+`다. 맨 위에 `Reset All`이 있다.

| 줄 | 값의 범위와 단계 | mpv 속성 |
| --- | --- | --- |
| Aspect Ratio | Original, 16:9, 4:3, 1:1, 16:10, 2.00:1, 2.21:1, 2.35:1, 2.39:1, 5:4 | `video-aspect-override` |
| Crop | 같은 목록 | `video-crop`(영상 크기에서 계산) |
| Rotate | 왼쪽으로, 오른쪽으로. 90도씩 | `video-rotate` |
| Flip | 좌우, 상하 | GLSL 셰이더 켜고 끄기(`src/shaders/flip-h.glsl`) |
| Zoom | −3 – 3, 0.05씩 | **Setdown에서는 뺀다**(4.11절) |
| Contrast, Brightness, Gamma, Saturation, Hue | 각각 −100 – 100, 1씩 | 같은 이름의 속성 |
| Subtitle Delay | −999.9 – 999.9, 0.1초씩 | `sub-delay` |
| Audio Delay | −999.9 – 999.9, 0.1초씩 | `audio-delay` |
| Playback Speed | 0.25 – 10, 0.25씩 | `speed` |

자막이 소리보다 늦거나 빠를 때 맞추는 일이 `Subtitle Delay` 한 줄이다. 키로는 `,`와 `.`이다.

### 4.7 키보드

Cine의 표(`shortcuts.py:27-93`)를 그대로 쓴다. 전체는 부록 B에 있다. 자주 쓰는 것만 적는다.

| 키 | 동작 |
| --- | --- |
| `Space`, `k`, `p` | 재생/일시정지 |
| `Space`를 0.5초 넘게 누르고 있기 | 누르는 동안 2배속 |
| `←` `→` | 5초 뒤로, 앞으로 |
| `j` `l` | 10초 뒤로, 앞으로 |
| `↑` `↓` | 음량 5씩 |
| `m` | 음소거 |
| `z` `Z` | 다음, 이전 자막 트랙 |
| `c` | 자막 보이기/숨기기 |
| `,` `.` | 자막 싱크 0.1초 당기기, 밀기 |
| `G` `F` | 자막 크게, 작게 |
| `PgUp` `PgDn` | 자막 위로, 아래로 |
| `a` `A` | 다음, 이전 음성 트랙 |
| `[` `]` `Backspace` | 느리게, 빠르게, 원래 속도 |
| `Ctrl+[` `Ctrl+]` | 한 프레임 뒤로, 앞으로 |
| `Ctrl+←` `Ctrl+→` | 이전, 다음 챕터 |
| `f`, `F11`, 더블클릭 | 전체 화면. `Esc`로 나감 |
| `s` `S` | 스크린샷. 자막 포함, 자막 없이 |
| `Ctrl+L` | A-B 반복 지점 |
| `L` | 파일 반복 |
| `i` `I` | 재생 통계(코덱, 버린 프레임, 하드웨어 디코딩 여부) |

키를 누르면 mpv가 영상 안에 `Volume: 85%`, `Subtitle Delay: 0.3` 같은 글자를 잠깐 그린다. Cine가 각 줄에 `show-text`를 붙여 놓았기 때문이다(`shortcuts.py`). 화면 쪽에서 따로 만들 것이 없다.

키 이름은 `event.code`로 읽는다. 한글 입력 상태에서 `z`를 누르면 `event.key`가 `ㅋ`이 되기 때문이다. 그림 뷰어가 같은 방식이다(`core/image/image-keys.ts`).

Setdown의 앱 단축키와 겹쳐서 빼는 줄이 있다(4.11절).

### 4.8 마우스

`window.py:1577-1705`에서 가져온다.

| 입력 | Cine | Setdown |
| --- | --- | --- |
| 왼쪽 클릭 | 설정. 기본값은 아무 일 없음 | **재생/일시정지**(1.2절의 1번) |
| 오른쪽 클릭 | 설정. 기본값은 재생/일시정지 | **메뉴** |
| 더블클릭, 가운데 클릭 | 전체 화면 | 그대로 |
| 길게 누르기 | 누르는 동안 2배속 | 그대로 |
| 휠 | 음량 5씩 | 그대로 |
| Shift+휠, 좌우 휠 | 5초 탐색 | 그대로 |
| Ctrl+휠 | 포인터 자리를 중심으로 확대 | Setdown의 탭 확대(지금 그대로) |
| 뒤로, 앞으로 버튼 | 이전, 다음 파일 | Setdown의 탭 기록(지금 그대로) |

클릭 한 번이 재생/일시정지일 때 Cine는 더블클릭과 구별하려고 더블클릭 시간만큼 기다린 뒤 실행한다(`window.py:1620-1657`). 그대로 한다.

### 4.9 숨김 규칙

`window.py:584-637`에서 가져온다.

- 포인터가 움직이면 조작 줄이 300 ms에 걸쳐 나타난다. 마지막 움직임에서 2초 뒤에 사라진다.
- 포인터가 조작 줄 위에 있거나, 메뉴나 ⚙가 열려 있거나, 재생할 것이 없으면 사라지지 않는다.
- 전체 화면에서는 조작 줄과 함께 포인터도 숨긴다.
- `Tab`이나 `Enter`를 누르면 조작 줄이 3초 동안 나타난다. 키보드로 버튼에 갈 수 있게 하기 위해서다.
- 재생과 일시정지가 바뀔 때 화면 가운데에 아이콘이 385 ms 동안 떴다 사라진다(`window.blp:36-50`).
- 불러오는 동안은 가운데에 스피너가 돈다.

### 4.10 기억하는 것

Cine는 설정 창이 있다(`preferences.blp`). 1단계에서는 설정 창을 만들지 않고 값만 기억한다. Setdown에는 공용 설정 저장소가 없고 화면마다 `localStorage`에 자기 값을 둔다. 그림 뷰어의 `image-viewer-state.svelte.ts`와 같은 방식으로 한다.

| 값 | Cine 기본값 | Setdown |
| --- | --- | --- |
| 음량 | 100 | 같음. 기억 |
| 남은 시간 표시 | 꺼짐 | 같음. 기억 |
| 반복 | 꺼짐 | 같음. 기억 |
| 자막 크기 | 1 | 같음. `G`, `F`로 바꾼 값을 기억 |
| 자막 글꼴 | Adwaita Sans SemiBold | 시스템의 `sans-serif` 굵게. 한글은 fontconfig가 한글 글꼴로 채운다 |
| 자막 색, 테두리 | `#ebebeb`, 테두리 2 | 같음 |
| 선호 자막 언어 | 비어 있음 | 앱의 언어. 한국어 환경이면 `ko` |
| 선호 음성 언어 | 비어 있음 | 같음. 파일이 정한 기본 트랙을 쓴다 |
| 하드웨어 디코딩 | 켜짐 | 켜짐 |
| 재생 위치 저장 | 꺼짐(mpv의 watch-later) | Setdown의 기존 읽기 위치 저장을 쓴다. 항상 이어서 재생한다 |

선호 자막 언어를 앱의 언어로 두는 것은 Cine와 다르다. mkv 안에 자막이 여러 언어로 들어 있을 때 한국어를 먼저 고르게 하려는 것이다. 음성은 건드리지 않는다. 원어와 더빙이 함께 든 파일에서 더빙이 자동으로 골라지면 곤란하다.

### 4.11 Cine와 다르게 하는 것

전부 적는다. 여기 없는 것은 Cine와 같게 만든다.

| # | Cine | Setdown | 이유 |
| --- | --- | --- | --- |
| 1 | 윗줄: `Open ▾`, 제목, `☰`, `✕` | 없음 | 탭 줄, 주소창, 앱 메뉴가 한다. `Add Subtitle Track`과 `Add Audio Track`은 Cine에서도 자막·음성 메뉴 첫 줄에 있어서 거기 남는다 |
| 2 | 시작 화면(Drag and drop files here) | 없음 | 탭은 항상 파일을 하나 갖고 있다 |
| 3 | Shuffle, Playlist, Watch History, Save Session | 없음 | 재생 목록 개념이 없다 |
| 4 | Previous/Next의 순서는 mpv가 만든 폴더 목록 | Setdown의 폴더 순서 | 그림 뷰어와 같은 순서여야 한다 |
| 5 | Loop가 세 상태 | 두 상태(꺼짐, 파일) | 목록이 없다 |
| 6 | ⚙의 Zoom 줄, Ctrl+휠 확대 | 없음. 주소창 끝의 확대, `Ctrl`+`±`, 핀치가 한다 | Setdown의 탭 확대가 이미 있고 테스트가 지키고 있다. 확대가 두 벌이면 안 된다. `=`, `+`, `-` 키는 같은 탭 확대를 움직인다 |
| 7 | `Ctrl+Z`: 이전 보조 자막 | 없음 | 앱의 실행 취소 단축키다. `Alt+Z`로 한 방향으로는 돌 수 있다 |
| 8 | `Ctrl+-`, `Ctrl+=`: 음성 싱크 | 키 없음. ⚙의 Audio Delay 줄은 있다 | 앱의 확대 단축키다 |
| 9 | 마우스 뒤로/앞으로: 이전/다음 파일 | 탭 기록 | 앱 전체의 규칙이다 |
| 10 | 클릭 기본값 | 4.8절 | 1.2절의 1번 |
| 11 | 스크린샷: `사진/Cine Screenshots/cine_0001.jpg` | `사진/Setdown Screenshots/<동영상 이름>-0001.jpg` | 어느 영상의 장면인지 이름에 남는 편이 낫다 |
| 12 | 영상 바깥 여백은 검정 | 테마의 바탕색 | 그림 뷰어에서 정한 규칙이다. mpv의 `background-color`로 준다 |
| 13 | 사용자 `mpv.conf`, `input.conf`, 스크립트를 읽음 | 읽지 않음 | 설정 없이 돌아가야 한다. 남의 설정이 끼어들면 문제를 재현할 수 없다 |
| 14 | 주소(URL) 열기, yt-dlp | 없음 | 로컬 파일만 연다 |
| 15 | 설정 창 | 4단계 | 4.10절 |
| 16 | 탐색 바 썸네일 | 4단계 | Cine에서도 기본값이 꺼짐이다 |
| 17 | MPRIS(키보드의 미디어 키, GNOME 상단 막대) | 4단계 | |
| 18 | 선호 자막 언어가 비어 있음 | 앱의 언어 | 4.10절 |

### 4.12 Setdown에 이미 있어서 그대로 두는 것

- 탭별 확대와 주소창 끝의 확대 표시(`Video 100%`).
- 재생 위치 기억과 재시작 뒤 복원. 묻지 않고 이어서 재생한다.
- 탭이 가려져도 소리는 계속 난다. mpv 엔진에서는 가려진 동안 화면 그리기만 건너뛴다.
- 동영상 탭에서 `Ctrl+C`는 파일을 복사한다.
- 저장과 찾기는 꺼져 있다.

재생 중에는 화면이 꺼지지 않게 한다. Cine도 그렇게 한다(`window.py:1733-1747`). Electron의 `powerSaveBlocker`를 쓴다.

## 5. 엔진

### 5.1 구조

```
 렌더러 (샌드박스)              메인 프로세스                  도우미 프로세스 setdown-video-host
┌───────────────────────┐    ┌────────────────────────┐    ┌───────────────────────────────────┐
│ VideoSurface.svelte   │    │ video-engine-manager   │    │ libmpv.so.2                       │
│  Cine식 조작 화면       │IPC │  도우미 시작, 종료, 감시  │표준 │  (FFmpeg, libass, libplacebo 포함) │
│  <canvas>에 프레임 그림  │◄──►│  명령과 속성을 중계      │입출력│  디코딩, 자막, 소리 출력            │
│                       │    │                        │◄──►│                                   │
│ preload               │    │ importSharedTexture    │    │ EGL + GBM으로 dmabuf에 그림         │
│  공유 텍스처 수신        │◄───│ sendSharedTexture      │◄───│ 버퍼의 fd를 유닉스 소켓으로 전달      │
└───────────────────────┘    └────────────────────────┘    └───────────────────────────────────┘
```

도우미를 따로 두는 이유는 셋이다.

- **앱이 죽지 않아야 한다.** 동영상 디코더는 아무 파일이나 받는다. 깨진 파일이 디코더를 죽일 수 있다. Setdown은 저장하지 않은 문서를 들고 있는 편집기다. 재생기가 죽을 때 같이 죽으면 안 된다.
- **Electron의 FFmpeg와 부딪히지 않아야 한다.** Electron은 자기 `libffmpeg.so`를 싣고 있다. 같은 프로세스에 FFmpeg가 두 벌 들어가면 같은 이름의 함수가 겹친다.
- **`electron-libmpv`가 Linux에서 같은 결론에 이르렀다.** `vendor/electron-libmpv/src/mpv_helper_linux.cc`가 그 도우미다.

도우미는 Rust로 쓴다. `tooling/language-host`가 이미 Rust이고 빌드 스크립트(`apps/desktop/scripts/build-language-host.mjs`)가 cargo를 부르고 있어서 도구가 하나 늘지 않는다. libmpv, libEGL, libgbm은 실행할 때 `dlopen`으로 연다. 빌드할 때 Mesa 헤더가 필요 없고, GPU 라이브러리가 없는 컴퓨터에서도 도우미가 뜬 뒤 대체 경로로 갈 수 있다.

동영상 탭 하나에 도우미 하나를 띄운다. 프로토콜이 단순해지고, 탭을 닫으면 메모리가 프로세스째로 돌아온다.

### 5.2 프레임 경로와 실측

경로는 이렇다.

1. 도우미가 GPU 버퍼 세 개를 만든다(GBM, BGRA, **LINEAR 수정자를 명시**).
2. 버퍼의 파일 디스크립터를 유닉스 소켓의 `SCM_RIGHTS`로 메인에 넘긴다. 처음 한 번과 크기가 바뀔 때만이다.
3. mpv가 새 프레임을 그릴 때가 되면 도우미가 빈 버퍼에 그리고 "몇 번 버퍼에 그렸다"고 알린다.
4. 메인이 `sharedTexture.importSharedTexture`로 그 버퍼를 Chromium에 들여오고 `sendSharedTexture`로 렌더러에 보낸다.
5. 렌더러의 preload가 받아서 `VideoFrame`으로 바꾸고 캔버스에 그린다.
6. Chromium이 그 버퍼를 다 쓰면 메인이 도우미에 "그 버퍼 비었다"고 알린다.

픽셀은 한 번도 복사되지 않는다. 이 경로의 각 부분을 이 컴퓨터에서 확인했다. Electron 45.3.3, AMD Radeon 780M, 보이지 않는 화면이다. 실험은 버퍼에 단색을 칠해 넘긴 것이고 mpv는 아직 끼지 않았다.

| 확인한 것 | 결과 |
| --- | --- |
| X11 백엔드(XWayland). Setdown의 기본값 | 들여오기 성공. 렌더러가 읽은 픽셀이 칠한 색과 정확히 같다 |
| Wayland 백엔드 | 같음 |
| 수정자를 명시하지 않은 버퍼 | **오류 없이 검은 화면.** Chromium 로그에만 `nullptr returned from gbm_bo_import`가 남는다 |
| GPU가 없는 화면(Xvfb) | `importSharedTexture`가 `GPU is not available`을 던진다 |
| preload가 샌드박스 안에 있을 때(Setdown의 설정) | 동작한다 |
| `VideoFrame`을 `contextBridge` 너머 페이지로 넘기기 | 넘어간다. 페이지 쪽 캔버스에 그려진다 |
| `/proc/<pid>/fd/<n>`으로 버퍼 다시 열기 | 안 된다(ENXIO). 소켓으로 넘겨야 한다 |
| NVIDIA 노드(`renderD129`) | **확인하지 못했다.** 내 실험 도구가 그 버퍼에 색을 칠하지 못했다 |

초당 60장을 10초 동안 보낸 결과다(`probes/shared-texture-rate-*.json`).

| | 1920×1080 | 3840×2160 |
| --- | --- | --- |
| 보낸 프레임 / 렌더러가 그린 프레임 | 601 / 601 | 601 / 601 |
| 한 화면 갱신에 새 프레임이 정확히 하나씩 들어간 횟수 | 601 | 601 |
| 메인에서 들여와 보내고 답을 받기까지 | 중앙값 0.78 ms, 95% 1.21 ms, 최대 5.2 ms | 0.80 ms, 1.20 ms, 3.9 ms |
| 보낸 순간부터 다음 화면 갱신까지 | 중앙값 6.5 ms, 최대 9.7 ms | 11.6 ms, 13.5 ms |
| CPU(코어 하나 기준). 메인, GPU, 렌더러 | 0.4%, 0.9%, 0.4% | 0.4%, 0.9%, 0.4% |
| 쉬지 않고 보냈을 때의 한계 | 초당 1,120장 | 초당 327장 |

메인 프로세스를 거쳐 가는 것이 병목이 될까 걱정했는데 아니다. 60장에 필요한 것의 5배에서 18배까지 여유가 있다.

실험에서 배운 것 두 가지를 구현에 반영한다.

- **검은 화면은 오류로 오지 않는다.** 그래서 앱을 띄운 뒤 첫 동영상을 열 때 자가 진단을 한 번 한다. 도우미가 두 가지 색을 칠한 버퍼를 보내고, 렌더러가 두 점을 읽어 색이 맞는지 본다. 틀리면 그 실행 동안은 대체 경로를 쓴다.
- **`app.getGPUFeatureStatus()`는 믿을 수 없다.** 앱이 막 떴을 때는 GPU가 있어도 `disabled_software`라고 답했고 10초 뒤에는 `enabled`였다. 경로는 자가 진단으로 고른다.

GPU가 둘인 컴퓨터가 있다. 이 컴퓨터가 그렇다(AMD 내장, NVIDIA 외장). 도우미는 Chromium이 쓰는 GPU의 렌더 노드를 열어야 한다. 메인이 `app.getGPUInfo()`에서 활성 장치의 제조사·장치 번호를 얻어 `/sys/class/drm/renderD*/device/`와 맞춰 고른다.

### 5.3 대체 경로

순서대로 내려간다.

| # | 경로 | 언제 | 상태 |
| --- | --- | --- | --- |
| 1 | GPU 버퍼 공유(5.2절) | 자가 진단 통과 | AMD에서 확인 |
| 2 | 도우미가 그린 프레임을 메모리로 읽어 바이트로 전달 | 자가 진단 실패, 또는 Chromium에 GPU가 없음 | **속도를 재지 못했다** |
| 3 | 지금의 `<video>` | 도우미가 아예 뜨지 않음. Windows와 macOS는 이식 전까지 이 경로 | 지금 동작 |

2번은 느리다. 1080p 한 장이 8.3 MB이고 초당 30장이면 250 MB다. 그리는 크기를 창 크기로 제한하면 줄어든다. mpv에는 소프트웨어 렌더 API(`MPV_RENDER_API_TYPE_SW`, `vendor/mpv/include/mpv/render.h:145-148`)가 있고 `electron-libmpv`도 같은 대체 경로를 갖고 있다(`linux_ipc_proto.h`의 `EVT_SW_FRAME`). NVIDIA 전용 드라이버에서 1번이 안 되면 그 사용자들은 2번으로 보게 되므로, 2번의 속도는 3단계에서 반드시 재야 한다.

보이지 않는 Xvfb 화면에는 GPU가 없다. 기본 e2e 테스트는 자연스럽게 2번을 시험하고, `SETDOWN_TEST_DISPLAY=xwayland`로 돌리면 1번을 시험한다. 둘 다 돌린다.

### 5.4 도우미와 주고받는 말

`language-host`와 같은 방식이다. 표준 입출력에 한 줄에 JSON 하나씩이다(`main/language/zed-language-host.ts`). 파일 디스크립터만 따로 유닉스 소켓으로 간다.

| 방향 | 메시지 | 내용 |
| --- | --- | --- |
| 메인 → 도우미 | `load` | 파일 경로, 시작 위치 |
| | `command` | mpv 명령 글자 그대로. `seek -5`, `cycle pause`, `sub-add …` |
| | `set` | 속성 이름과 값. `volume`, `sid`, `sub-delay` |
| | `observe` | 지켜볼 속성 목록 |
| | `resize` | 캔버스의 실제 픽셀 크기 |
| | `visible` | 탭이 보이는지. 안 보이면 그리기를 건너뛴다 |
| | `release` | 다 쓴 버퍼 번호 |
| | `shutdown` | |
| 도우미 → 메인 | `ready` | libmpv 버전, 고른 경로 |
| | `pool` | 버퍼 크기, 줄 길이, 수정자. fd는 소켓으로 |
| | `frame` | 버퍼 번호, 세대 번호 |
| | `property` | 속성 이름과 새 값 |
| | `end-file` | 끝난 이유, 오류 글자 |
| | `log` | 수준과 글자. 메인이 자기 로그로 흘린다 |

메인 쪽에 네이티브 부품이 하나 필요하다. Node는 유닉스 소켓에서 파일 디스크립터를 받는 방법을 주지 않는다. `recvmsg`를 감싼 작은 N-API 애드온을 만든다. 하는 일은 소켓 쌍 만들기, 메시지와 fd 받기, 닫기 셋이다. N-API는 Node 판이 바뀌어도 다시 빌드할 필요가 없다.

지켜볼 속성은 Cine가 지켜보는 것과 같다(`window.py:1838-2330`): `pause`, `time-pos`, `duration`, `seeking`, `volume`, `mute`, `track-list`, `sid`, `aid`, `vid`, `chapter-list`, `chapter`, `loop-file`, `ab-loop-a`, `ab-loop-b`, `sub-scale`, `sub-visibility`, `video-params`, `idle-active`, `media-title`.

키 입력도 Cine처럼 mpv에 맡긴다. Cine는 자기 단축키 표를 `load-input-conf memory://…` 명령으로 mpv에 넣고(`window.py:255`), 키가 눌리면 `keypress <이름>`을 보낸다(`window.py:1506-1575`). 우리도 `core/video/video-bindings.ts`에 표를 하나 두고 같은 방식으로 넣는다. 표가 하나이므로 단축키 도움말도 같은 표에서 나온다.

### 5.5 mpv 옵션

| 옵션 | 값 | Cine | 까닭 |
| --- | --- | --- | --- |
| `vo` | `libmpv` | 같음 | 렌더 API로 그린다 |
| `osc`, `input-builtin-bindings` | 끔 | 같음 | 화면과 키는 우리 것 |
| `config`, `load-scripts` | 끔 | 켬 | 4.11절의 13번. 내장 통계 화면은 켠다 |
| `ytdl` | 끔 | 켬 | 로컬 파일만 |
| `keep-open` | 켬 | 같음 | 끝나면 마지막 장면에 멈춘다 |
| `sub-auto` | **끔** | `fuzzy` | 자막 파일은 Setdown이 찾는다. mpv가 먼저 찾으면 SMI가 FFmpeg로 가 버린다(7.5절) |
| `audio-file-auto` | `fuzzy` | 같음 | |
| `autocreate-playlist` | 끔 | `filter` | 폴더 순서는 Setdown이 정한다 |
| `sub-border-size`, `sub-color`, `sub-use-margins` | 2, `#ebebeb`, 끔 | 같음 | |
| `osd-*` | Cine와 같은 값 | | 키를 눌렀을 때 뜨는 글자 |
| `volume-max` | 150 | 같음 | 슬라이더는 130까지 |
| `audio-client-name` | `Setdown` | `Cine` | 시스템 음량 조절에 뜨는 이름 |
| `hwdec` | 복사 방식부터(`vaapi-copy`, `nvdec-copy`) | 켬 | 화면 연동이 필요 없어서 실패할 곳이 적다. 복사 없는 `vaapi`는 2단계 끝에 재 보고 켠다 |
| `video-sync`, `video-timing-offset` | `audio`, 0 | | `electron-libmpv`의 값(`mpv_helper_linux.cc:573-574`) |
| `background-color` | 테마의 바탕색 | 검정 | 4.11절의 12번 |
| `screenshot-directory`, `screenshot-template` | 4.11절의 11번 | | |
| `save-position-on-quit` | 끔 | 설정 | Setdown의 읽기 위치 저장을 쓴다 |

mpv의 음량은 이미 세제곱 곡선이다(`vendor/mpv/player/audio.c:176-177`). 슬라이더 값을 그대로 넣으면 된다.

복사 없는 VAAPI를 켜려면 mpv에 렌더 노드의 fd를 줘야 한다(`MPV_RENDER_PARAM_DRM_DISPLAY_V2`). 주지 않으면 mpv가 포기한다(`vendor/mpv/video/out/hwdec/hwdec_vaapi.c:63-70`).

### 5.6 소리와 화면의 박자

소리는 mpv가 직접 낸다. PulseAudio를 먼저 쓰고 없으면 ALSA를 쓴다. PipeWire를 쓰는 배포판도 PulseAudio 호환 서버를 띄워 놓으므로 이 경로로 소리가 난다.

화면은 mpv가 그린 뒤 메인과 렌더러를 거쳐 나간다. 5.2절에서 잰 대로 6–12 ms가 더 걸리고, 거기에 화면 갱신 한 번이 더 붙는다. 소리가 그만큼 앞선다. 도우미가 프레임마다 보낸 시각을 찍고 렌더러가 화면에 올린 시각을 돌려주면 평균 지연을 알 수 있다. 그 값만큼 소리를 늦춘다. 이 보정은 사용자가 조절하는 Audio Delay와 따로 두어서 ⚙에는 0으로 보이게 한다. **실제 지연은 mpv를 끼운 뒤에야 잴 수 있다.**

### 5.7 엔진 둘, 화면 하나

화면은 엔진이 무엇인지 모른다. 엔진 인터페이스는 mpv의 말투를 쓴다. 명령은 글자(`seek -5`)이고 상태는 속성(`time-pos`)이다.

| | mpv 엔진 | `<video>` 엔진 |
| --- | --- | --- |
| 어디서 | Linux(2단계부터) | 1단계 전부. 그 뒤로는 3번 대체 경로와 Windows·macOS |
| 재생, 탐색, 음량, 속도, 반복 | mpv | `HTMLVideoElement`의 속성으로 옮긴다 |
| 자막 | mpv가 영상 안에 그린다 | 영상 위에 DOM으로 그린다 |
| 음성 트랙, 챕터, 프레임 넘기기, 화질 조절, 통계 | 있음 | 없음 |

엔진이 못 하는 것은 화면에서 뺀다. 눌러도 아무 일이 없는 줄을 두지 않는다는 기존 규칙대로다. `<video>` 엔진에서는 음성 버튼이 보이지 않고, ⚙에는 Rotate, Flip, Subtitle Delay, Playback Speed만 남는다.

## 6. libmpv를 앱에 넣기

이 절은 mpv의 빌드 파일과 다른 프로젝트의 배포 방식을 읽고 정리한 것이다. **빌드를 실제로 돌려 보지는 않았다.** 크기와 시간은 추정이다. 핵심 주장 가운데 mpv의 필수 의존성, `plain-gl` 옵션, VAAPI의 `render_fd` 요구, Electron 실행 파일이 요구하는 라이브러리 목록과 glibc 버전은 내가 소스와 바이너리에서 직접 대조했다.

### 6.1 받아 쓸 수 있는 것이 없다

| 후보 | 왜 안 되는가 |
| --- | --- |
| 배포판의 libmpv(Fedora의 `mpv-libs`) | 그 배포판의 glibc(Fedora 45는 2.44)에 묶인다. 직접 요구하는 라이브러리가 73개다. JACK, OpenAL, SDL2, Lua까지 한꺼번에 요구한다 |
| mpv의 AppImage(`pkgforge-dev/mpv-AppImage`) | libmpv 없이 빌드한 것이다(`-Dlibmpv=false`) |
| FFmpeg-Builds의 배포 파일 | FFmpeg뿐이다. libass, libplacebo, mpv는 여전히 빌드해야 한다 |
| Flatpak 런타임 | Flatpak 안에서만 쓸 수 있다. Cine, Celluloid, Haruna, Jellyfin이 모두 이 방식이고 그래서 FFmpeg를 직접 싣지 않는다 |

Jellyfin Desktop의 AppImage가 배포판 libmpv를 그대로 실으면 어떻게 되는지 보여 준다. `/usr/lib` 전체를 glibc와 로더까지 복사하고, 그 뒤에 Mesa 관련 파일을 다시 지운다. 실은 Mesa가 사용자 컴퓨터의 드라이버와 맞지 않아 EGL이 깨지기 때문이다.

### 6.2 빌드 방법

glibc 2.28 컨테이너(`quay.io/pypa/manylinux_2_28_x86_64`, AlmaLinux 8) 안에서 고정한 소스로 빌드한다. 2.28이면 Debian 10, RHEL 8, Ubuntu 20.04 이후가 전부 들어온다. Electron 45.3.3 실행 파일이 요구하는 glibc는 2.25이므로 Setdown이 뜨는 곳이면 libmpv도 뜬다. 이 컴퓨터에는 podman 6.2.1이 있다.

정적으로 넣는 것: FFmpeg, libass 0.17.5, libplacebo v7.387.0, dav1d(AV1 디코더. FFmpeg에는 자체 소프트웨어 AV1 디코더가 없다), uchardet, libdisplay-info, libstdc++.

mpv가 요구하는 libplacebo는 7.387.0 이상이다(`vendor/mpv/meson.build:30`). Fedora 45가 싣는 것은 7.360.1이어서 배포판 것으로는 이 mpv를 빌드할 수 없다. 직접 빌드해야 하는 이유가 하나 더 있는 셈이다.

mpv의 옵션은 이렇다.

```
meson setup build --buildtype=release --prefer-static -Ddefault_library=shared \
  -Dauto_features=disabled -Dlibmpv=true -Dcplayer=false -Dgpl=true \
  -Dlua=lua5.1 \
  -Dgl=enabled -Dplain-gl=enabled -Degl=enabled \
  -Ddrm=enabled -Dvaapi=enabled -Dvaapi-drm=enabled \
  -Dcuda-hwaccel=enabled -Dcuda-interop=enabled \
  -Dalsa=enabled -Dpulse=enabled \
  -Diconv=enabled -Duchardet=enabled -Dzlib=enabled -Dvector=enabled \
  -Dbuild-date=false
```

- `plain-gl`은 창 시스템 없이 OpenGL 렌더 API만 켜는 옵션이다(`meson.options:87`, `meson.build:1318-1324`). GL 함수는 도우미가 넘겨준다.
- `auto_features=disabled`로 나머지를 전부 끈다. X11, Wayland, Vulkan, JACK, SDL, CD, DVD, 블루레이가 빠진다.
- Lua는 통계 화면(`i` 키) 때문에 넣는다. mpv의 통계 화면은 내장 Lua 스크립트다(`vendor/mpv/player/lua/stats.lua`). 사용자가 "재생이 끊긴다"고 할 때 `i`를 눌러 화면을 보내 달라고 할 수 있다. 빼면 그 키만 없어진다.

FFmpeg는 디코딩만 넣는다.

```
--enable-gpl --enable-version3 --enable-static --disable-shared --enable-pic
--disable-autodetect --disable-debug --disable-doc --disable-programs --disable-avdevice
--disable-encoders --enable-encoder=png,mjpeg --disable-muxers
--enable-zlib --enable-libdav1d --enable-vaapi --enable-libdrm --enable-ffnvcodec --enable-nvdec
```

인코더는 스크린샷용 PNG와 JPEG만 남긴다. `--enable-nonfree`는 쓰지 않는다. 쓰면 배포할 수 없는 결과물이 된다.

### 6.3 넣는 것과 시스템 것을 쓰는 것

| 라이브러리 | 어떻게 | 이유 |
| --- | --- | --- |
| glibc | 시스템 | 실으면 안 된다 |
| libEGL, libGL, libgbm, libdrm | 시스템. 도우미가 `dlopen` | 드라이버와 맞아야 한다. `libgbm.so.1`은 Electron도 요구한다 |
| libva와 VA 드라이버 | 시스템. 있으면 쓴다 | 실은 libva는 더 새 libva로 빌드된 드라이버를 못 연다 |
| libpulse | 시스템. 있으면 쓴다 | |
| libasound | 시스템 | Electron이 요구한다. Setdown이 뜨는 곳에는 있다 |
| fontconfig, freetype, harfbuzz, fribidi | 시스템 | 이 컴퓨터에서는 넷 다 Electron이 불러오는 라이브러리 안에 있다. fontconfig는 시스템의 글꼴 설정을 읽어야 한다 |
| FFmpeg, libass, libplacebo, dav1d, uchardet | **정적으로 넣는다** | |

libva와 libpulse는 없어도 도우미가 떠야 한다. 필요할 때만 여는 연결 방식(Implib.so. FFmpeg-Builds가 쓰는 방법)을 쓰고, 도우미가 먼저 `dlopen`으로 있는지 확인해서 없으면 하드웨어 디코딩이나 PulseAudio를 목록에서 뺀다. **이 방식이 mpv의 빌드와 맞물리는지는 돌려 봐야 안다.**

### 6.4 결과물과 포장

- 결과물은 `libmpv.so.2` 하나와 도우미 실행 파일, fd 애드온이다. `dist-electron/video-host/`에 둔다. `language-host`와 같은 자리, 같은 방식이다. `package.json`의 `asarUnpack`에 `dist-electron/video-host/**/*`를 더한다.
- 도우미는 자기 옆의 `libmpv.so.2`를 절대 경로로 연다. 시스템에 libmpv가 깔려 있어도 쓰지 않는다. 개발할 때만 환경 변수로 다른 것을 가리킬 수 있게 한다.
- 크기는 압축 전 18–25 MiB, 패키지 안에서 7–10 MiB로 **추정**한다. 이 컴퓨터의 Fedora용 FFmpeg 전체가 24.4 MiB이고 그 가운데 libavcodec이 14.6 MiB라는 데서 계산했다.
- 빌드는 처음에 15–25분으로 **추정**한다. 이 컴퓨터는 메모리가 13 GiB이므로 다른 무거운 작업과 겹치지 않게 돌린다.
- 매번 빌드하지 않는다. 버전 파일과 빌드 스크립트의 해시로 결과물을 `target/media/<해시>/`에 저장해 두고, 해시가 같으면 꺼내 쓴다. `npm run build`는 저장된 것을 복사만 한다.
- 빌드가 끝나면 세 가지를 검사한다. `readelf -d`로 본 필요한 라이브러리가 허용 목록 안에 있는지, 요구하는 glibc 버전이 2.28 이하인지, 옛 배포판과 새 배포판 컨테이너에서 실제로 뜨는지.

### 6.5 deb, rpm, AppImage

electron-builder의 대상은 지금 AppImage, deb, rpm, tar.gz다. deb와 rpm에는 libva와 libpulse를 권장 의존성으로 적는다. 없어도 뜨지만 있으면 하드웨어 디코딩과 PulseAudio를 쓴다. AppImage가 자식 프로세스에 어떤 `LD_LIBRARY_PATH`를 넘기는지는 **확인하지 못했다.** 3단계에서 본다.

파일 연결도 고친다. 지금 `package.json`의 `fileAssociations`에는 mp4와 webm만 있고, `.desktop` 파일의 `MimeType=`에는 `video/*`가 아예 없다. `install-linux.sh`도 동영상에 대해 `xdg-mime`을 부르지 않는다.

### 6.6 라이선스와 특허

법률 조언은 아니다.

- mpv를 `-Dgpl=true`로 빌드하면 GPL-2.0 이상이고, FFmpeg를 `--enable-gpl --enable-version3`으로 빌드하면 GPL-3.0 이상이다. Setdown은 GPL-3.0이라 합칠 수 있다.
- GPL에 따라 라이선스 글을 같이 싣고, 정확히 어떤 소스로 어떻게 빌드했는지 제공해야 한다. 고정한 커밋 목록과 빌드 스크립트가 그 역할을 한다.
- H.264, HEVC, AAC, AC-3 같은 디코더는 일부 국가에서 특허가 걸려 있고, 어떤 자유 라이선스도 그 권리를 주지 않는다. Fedora가 자기 FFmpeg에서 이것들을 빼는 이유다. H.264와 AAC는 Electron이 이미 싣고 있어서 Setdown은 지금도 배포하고 있다(3.2절에서 재생된 것이 그 증거다). HEVC, AC-3, DTS, MPEG-2, WMV는 새로 싣게 된다. VLC, mpv, 곰플레이어, 팟플레이어가 전부 싣고 배포한다. 판단은 제품 주인의 몫이다(1.2절의 3번).

## 7. SMI 자막

### 7.1 무엇을 직접 하고 무엇을 mpv에 맡기는가

| 일 | 누가 |
| --- | --- |
| SMI 파일 찾기, 인코딩 판별, 읽기, 언어별로 나누기 | Setdown |
| 화면에 그리기, 싱크·크기·위치 조절, 스크린샷에 넣기 | mpv(libass) |
| SRT, ASS, VTT 등 다른 자막 파일 | mpv. Setdown은 찾아서 경로만 넘긴다 |
| mkv 안에 든 자막 | mpv |

SMI만 직접 읽는 이유는 3.3절에서 쟀다. 그리는 일까지 직접 하지 않는 이유는, 그러면 자막을 그리는 것이 둘이 되어 싱크 조절과 크기 조절을 두 벌 만들어야 하기 때문이다.

### 7.2 파서

`core/video/subtitle/sami.ts`에 둔다. Node나 Electron에 기대지 않는 순수한 함수다. 글자를 받아 언어별 자막 목록을 돌려준다.

규칙은 bomi의 `SamiParser`와 `RichTextBlockParser`(`vendor/bomi/src/bomi/subtitle/richtextblock.cpp`)에서 가져온다.

1. **머리에서 클래스 표를 읽는다.** `<STYLE>` 안의 `.KRCC { Name: Korean; lang: ko-KR; }`에서 클래스 이름, 표시 이름, 언어를 얻는다. 24개 파일 전부에 이 선언이 있었다.
2. **`<SYNC Start=밀리초>`로 자른다.** 대소문자를 가리지 않는다. 값에 따옴표가 있어도 없어도 읽는다. 닫는 태그는 기대하지 않는다.
3. **`<P Class=이름>`으로 언어를 정한다.** 선언하지 않은 클래스(24개 중 2개)도 그 이름으로 트랙을 만든다. 클래스가 아예 없으면 트랙 하나로 본다.
4. **끝나는 시각은 같은 클래스의 다음 SYNC다.** 다른 클래스의 SYNC는 영향을 주지 않는다. FFmpeg가 틀리는 지점이 여기다.
5. **`&nbsp;`만 있거나 비어 있는 문단은 "지우기"다.** 자막을 만들지 않고 앞 자막을 끝낸다.
6. **SYNC가 시간 순서가 아니면**(24개 중 4개) 클래스별로 나눈 뒤 시각으로 정렬한다.
7. **마지막 자막은 끝이 없다.** 시작에서 일정 시간(다른 재생기들처럼 몇 초) 뒤에 끝낸다. 값은 MPC-HC와 Kodi의 구현을 대조해서 정한다.
8. **글자 안의 태그는 아는 것만 남긴다.** `<br>`은 줄바꿈, `<b>` `<i>` `<u>`는 그대로, `<font color>`는 색으로 읽는다. 색은 `#ffff00`, `ffff00`, `yellow` 세 가지 표기를 전부 받는다. `<ruby>`의 `<rt>`는 괄호에 넣는다. 나머지 태그는 버리고 안의 글자는 남긴다.
9. **망가진 것을 견딘다.** `<--`로 시작하는 주석, `</STYLE>` 뒤에 떠 있는 글자, 닫히지 않은 `<font>`가 실제 파일에 있었다. 어느 것도 뒤의 자막을 삼키면 안 된다.

### 7.3 인코딩

`core/video/subtitle/subtitle-encoding.ts`에 둔다. 순서는 이렇다.

1. BOM이 있으면 그대로 따른다. UTF-8, UTF-16LE, UTF-16BE.
2. 엄격한 UTF-8로 읽어 본다. 성공하면 UTF-8이다.
3. CP949로 읽는다.

한국어 SMI는 사실상 UTF-8 아니면 CP949이므로 추측하는 라이브러리가 필요 없다. UTF-8이 아닌 바이트열이 우연히 올바른 UTF-8일 확률은 자막 길이에서는 없다고 봐도 된다.

조심할 것이 하나 있다. Electron 안의 `TextDecoder('euc-kr')`는 CP949의 확장 글자(`쌰`, `롥`, `웟` 같은 것)를 읽는다. 그런데 일반 Node 22의 같은 호출은 못 읽는다. 재 봤다. vitest는 일반 Node에서 돌기 때문에 단위 테스트가 통과해도 앱에서 다를 수 있고 그 반대도 된다. 그래서 판별 순서는 단위 테스트로, 실제 CP949 파일은 Electron을 띄우는 e2e 테스트로 확인한다.

### 7.4 mpv에 넘기기

언어 트랙 하나를 SRT 글자로 바꿔서 `sub-add`로 넣는다.

```
sub-add memory://<SRT 글자> auto "한국어" ko
sub-add memory://<SRT 글자> auto "English" en
```

- SRT로 바꾸는 이유는 mpv가 SRT를 "글자 자막"으로 다루기 때문이다. 글자 자막에는 사용자가 정한 글꼴, 색, 크기가 적용된다. ASS로 바꾸면 mpv가 "모양이 정해진 자막"으로 보고 그 설정을 적용하지 않는다.
- SRT는 SMI가 담는 것(색, 굵게, 기울임, 밑줄, 줄바꿈)을 다 담는다. FFmpeg의 SRT 디코더가 `<font color>`와 `<b>`를 읽는다.
- `memory://`는 주소 뒤의 글자를 그대로 파일 내용으로 쓰는 mpv의 기능이다(`vendor/mpv/stream/stream_memory.c:21-39`). Cine가 단축키 표를 같은 방법으로 넣는다. **자막 한 편 분량(수백 KB)이 명령 하나로 들어가는지는 돌려 봐야 안다.** 안 되면 도우미의 임시 폴더에 파일로 쓴다.
- 세 번째 값 `auto`는 "넣기만 하고 고르지는 않는다"다. 고르는 일은 Setdown이 한다. 앱의 언어와 같은 트랙이 있으면 그것을, 없으면 첫 트랙을 고른다.
- 네 번째와 다섯 번째 값이 제목과 언어다. 자막 메뉴에 `한국어 ‣ ko`로 뜬다(4.5절).

두 언어를 동시에 보는 것도 된다. mpv에 보조 자막(`secondary-sid`)이 있고 Cine의 `Alt+Z`가 그것이다. 영어 공부하는 사람이 한국어와 영어를 같이 띄우는 용도다.

`<video>` 엔진에서는 mpv가 없으므로 같은 자막 목록을 영상 위에 DOM으로 그린다. Subtitle Delay와 크기 조절은 그 겹침 화면에서 따로 구현한다. 이 경로는 SMI, SRT, VTT만 다룬다.

### 7.5 자막 파일 찾기

mpv의 `sub-auto`를 끄고 Setdown이 찾는다. 규칙은 Cine가 mpv에 준 설정(`sub_auto="fuzzy"`와 `sub_file_paths`)과 같게 만든다.

- 동영상과 같은 폴더, 그리고 그 안의 `sub`, `subs`, `subtitles`, `Sub`, `Subs`, `Subtitles`, `srt`, `srts`, `Srt`, `Srts` 폴더를 본다.
- 이름에 동영상 파일 이름이 들어 있는 자막 파일을 고른다. `영화.mkv`에 `영화.smi`, `영화.ko.srt`, `영화.kor.smi`.
- 이름이 정확히 같은 것이 먼저, 언어 꼬리가 붙은 것이 그다음, 이름을 포함만 하는 것이 마지막이다(`vendor/mpv/player/external_files.c:133-168`의 점수와 같은 순서).
- 확장자는 mpv의 목록을 쓴다(`vendor/mpv/options/options.c:1124-`).
- SMI는 7.2절의 파서로, 나머지는 경로째로 `sub-add`에 넘긴다.

폴더를 읽는 일은 메인이 한다. 열려 있는 동영상의 폴더와 그 자막 폴더만 읽는다.

## 8. Setdown 코드에서 바뀌는 곳

경로는 `apps/desktop/src/` 기준이다.

### 8.1 새로 생기는 것

| 자리 | 파일 | 내용 |
| --- | --- | --- |
| `core/video/` | `video-bindings.ts` | Cine의 단축키 표. 키, mpv 명령, 도움말 이름 |
| | `video-keys.ts` | `event.code`와 보조 키를 mpv의 키 이름으로 |
| | `video-options.ts` | ⚙ 각 줄의 범위, 단계, 기본값 |
| | `video-tracks.ts` | 트랙 이름 만들기, 기본 트랙 고르기 |
| | `video-time.ts` | 시각 표기 |
| | `video-siblings.ts` | 폴더의 이전·다음 동영상. `image-siblings.ts`의 순서 규칙을 같이 쓴다 |
| | `subtitle/sami.ts`, `sami-srt.ts`, `subtitle-encoding.ts`, `subtitle-files.ts` | 7절 |
| `renderer/video/` | `video-player.svelte.ts` | 상태와 명령. 그림 뷰어의 `image-viewer.svelte.ts`와 같은 역할 |
| | `VideoControls.svelte`, `VideoOptions.svelte`, `VideoTrackMenu.svelte` | Cine의 조작 줄, ⚙, 메뉴 |
| | `element-engine.ts`, `mpv-engine.ts` | 5.7절의 두 엔진 |
| | `SubtitleOverlay.svelte` | `<video>` 엔진의 자막 겹침 화면 |
| | `video-state.svelte.ts` | 기억하는 값(4.10절) |
| `main/video/` | `video-engine-manager.ts` | 도우미를 띄우고 감시한다. 창이 가진 파일만 열게 한다 |
| | `video-host.ts` | 5.4절의 말을 주고받는다. `zed-language-host.ts`를 본뜬다 |
| | `video-ipc.ts`, `subtitle-reader.ts` | 렌더러와의 통로, 자막 폴더 읽기 |
| 저장소 루트 | `tooling/video-host/` | 도우미(Rust) |
| | `tooling/video-fd/` | fd를 받는 N-API 애드온 |
| | `tooling/media-build/` | 6.2절의 컨테이너 빌드. 버전 파일, 스크립트 |
| `apps/desktop/scripts/` | `build-video-host.mjs` | `build-language-host.mjs`와 같은 모양. 빌드 뒤 도우미를 실제로 띄워 보는 확인까지 |

### 8.2 고치는 것

| 파일 | 무엇을 |
| --- | --- |
| `core/document/document-profile.ts` | `VIDEO_EXTENSIONS`를 넓히고 `BINARY`에서 동영상 확장자를 뺀다 |
| `renderer/video/VideoSurface.svelte` | 다시 쓴다. 머리줄을 없애고 조작 줄을 올린다 |
| `renderer/App.svelte:97-101` | 새 속성(`focused`, `actions`)을 넘긴다. 그림 뷰어가 받는 것과 같다 |
| `renderer/workspace/media-cache.ts` | 동영상의 키에서 파일 경로를 뺀다. 이전·다음으로 넘어갈 때 화면을 새로 만들지 않게 한다. 그림 뷰어가 그렇게 돼 있다 |
| `preload/index.ts`, `protocol/desktop-api.ts`, `renderer/ports/desktop-port.ts` | `VideoPort`가 지금은 `mediaUrl` 하나다. 엔진 통로, 자막 읽기, 전체 화면, 메뉴를 더한다 |
| `main/documents/image-view-ipc.ts` | 전체 화면 처리를 동영상도 쓰게 한다 |
| `main/menu/` | 동영상 우클릭 메뉴. `image-menu.ts`와 같은 방식으로 네이티브 메뉴 층에 띄운다 |
| `main/main.ts` | 도우미 관리자를 만들고, 앱이 끝날 때 도우미를 전부 끝낸다 |
| `scripts/build-electron.mjs`, `package.json` | 도우미 빌드를 끼우고 `asarUnpack`, `fileAssociations`, `mimeTypes`를 고친다 |
| `build/setdown.desktop.in`, `scripts/install-linux.sh` | `video/*` 연결 |
| `test/suites.json` | 새 e2e 파일을 전부 등록한다. 등록하지 않으면 테스트 수집이 실패한다 |
| `docs/architecture/overview.md`, `docs/contracts/reading-surfaces.md` | 동영상 엔진의 계약을 적는다. 지금은 "아직 없다"고 적혀 있다 |

구조 규칙(`src/architecture-boundaries.test.ts`)은 그대로 지킨다. `core/`는 Node와 Electron을 모른다. 파서와 표가 전부 `core/`에 있는 이유다.

## 9. 단계

### 1단계: 화면과 SMI (네이티브 코드 없음)

지금의 `<video>` 위에 만든다.

- Cine의 조작 줄, 탐색 바, 음량, ⚙(이 엔진이 하는 줄만), 숨김 규칙, 키보드, 마우스, 전체 화면.
- 같은 폴더의 이전·다음 동영상.
- SMI 파서, 인코딩 판별, 자막 찾기, 자막 메뉴, 자막 겹침 화면. SRT와 VTT도 같은 겹침 화면으로.
- Chromium이 재생하는 것이 들어 있는 확장자를 연다(mkv, mov). 3.2절에서 온전히 재생된 10가지가 이 범위다. 같은 mkv라도 HEVC가 들어 있으면 이 엔진에서는 화면이 나오지 않으므로, 그때는 지금처럼 재생할 수 없다고 알린다.

끝났다고 보는 기준: 조작과 키에 대한 e2e 테스트가 통과한다. 실제 SMI 24개에서 언어별 자막 수가 손으로 센 문단 수와 맞는다. 테스트 도구 없이 앱을 그냥 띄워서 한국어·영어가 든 SMI로 언어를 바꿔 본다.

이 단계가 끝나면 Windows와 macOS에도 같은 화면과 SMI가 들어간다.

### 2단계: libmpv 엔진

- 컨테이너 빌드로 `libmpv.so.2`를 만든다. 6.4절의 세 가지 검사를 통과시킨다.
- 도우미를 만든다. 먼저 소리와 속성만, 그다음 소프트웨어 프레임, 그다음 GPU 버퍼.
- fd 애드온과 메인 쪽 중계를 만든다. 자가 진단을 넣는다.
- 화면 밑에 mpv 엔진을 끼운다. 음성·영상·챕터 메뉴, ⚙의 나머지 줄, 프레임 넘기기, A-B 반복, 스크린샷, 통계가 켜진다.
- SMI를 `sub-add`로 넘긴다.
- 확장자를 전부 연다.

끝났다고 보는 기준: 3.2절의 32개가 전부 화면과 소리와 함께 재생된다. 1080p 60장짜리 실제 영상에서 mpv가 세는 버린 프레임이 0에 가깝다. 소리와 화면의 지연을 재서 보정값을 넣었다.

### 3단계: 견고함과 배포

- 대체 경로 2번의 속도를 재고 다듬는다.
- 도우미가 죽으면 화면에 알리고, 다시 재생을 누르면 죽은 자리에서 이어 간다.
- NVIDIA에서 확인한다. 이 컴퓨터에 NVIDIA 카드가 있다.
- deb, rpm, AppImage, tar.gz 각각을 깨끗한 컨테이너에 설치해 띄워 본다.
- 파일 연결, 라이선스 글, 소스 제공 문서.

### 4단계: 나중

탐색 바 썸네일, 설정 창, 미디어 키, 그림과 동영상을 섞어 넘기기, Windows와 macOS의 mpv 엔진. Electron의 공유 텍스처는 Windows에서 D3D11 핸들, macOS에서 IOSurface를 받고, mpv HEAD에 D3D11 렌더 API가 들어와 있다.

## 10. 검증 계획

`AGENTS.md`의 규칙대로 Electron을 띄우는 테스트는 전부 `with-isolated-display.sh`를 거쳐 보이지 않는 화면에서 돌린다.

| 무엇을 | 어떻게 |
| --- | --- |
| SMI 파서 | 3.3절의 변칙 하나하나를 재현한 작은 파일로 단위 테스트. 실제 자막은 저작물이라 저장소에 넣지 않는다 |
| 실제 SMI 24개 | 고정한 커밋에서 받아 오는 스크립트로 내려받아 돌린다. 출처는 `probes/smi-github-search.tsv` |
| CP949 | 앱을 띄우는 e2e(7.3절) |
| 단축키 표 | Cine의 원본 표와 한 줄씩 대조하는 테스트. 뺀 줄은 4.11절의 목록과 같아야 한다 |
| 조작 화면 | e2e. 숨김 시간, 클릭과 더블클릭, 탐색 바 끌기, 메뉴 |
| 형식 | 3.2절의 32개를 테스트용 작은 파일로 저장소에 둔다. 만드는 스크립트는 `probes/playback-make-clips.sh.txt` |
| GPU 경로 | `SETDOWN_TEST_DISPLAY=xwayland`. 보이지 않지만 GPU가 있다 |
| 대체 경로 | 기본 Xvfb. GPU가 없다 |
| 소리 | 테스트에서는 소리 출력을 끄고 mpv의 속성으로 확인한다. 보이지 않는 세션에는 소리 서버가 없다 |
| 성능 | 실제 영상(자유 라이선스의 공개 영화)을 고정 주소에서 받아 mpv의 버린 프레임 수를 잰다 |
| 마지막 확인 | 설치한 앱을 테스트 도구 없이 띄워서 본다. 테스트 통과가 곧 확인은 아니다 |

`media/video-reader.spec.ts`는 미리보기 성능 계약에 묶여 있다(`test/suites.json:355`). 동영상 화면을 고치면 `npm run test:preview-contract`를 돌린다.

## 11. 위험과 확인하지 못한 것

| # | 무엇 | 지금 아는 것 | 대비 |
| --- | --- | --- | --- |
| 1 | NVIDIA 전용 드라이버에서 GPU 버퍼 공유 | 확인하지 못했다 | 자가 진단이 실패하면 대체 경로로 간다. 3단계에서 이 컴퓨터의 NVIDIA로 확인 |
| 2 | 대체 경로 2번의 속도 | 재지 못했다 | 그리는 크기를 창 크기로 제한. 3단계에서 측정 |
| 3 | libmpv 정적 빌드 | 빌드 파일은 지원하지만 돌려 보지 않았다. mpv 쪽에서도 Linux에서 시험하는 구성이 아니다 | 2단계의 첫 일로 한다. 막히면 FFmpeg만 공유 라이브러리로 옆에 둔다 |
| 4 | 필요할 때만 여는 libva, libpulse 연결 | mpv 빌드와 맞물리는지 모른다 | 안 되면 두 라이브러리를 필수로 두고 패키지 의존성에 적는다. 그래도 없는 컴퓨터에서는 도우미가 뜨지 않고 `<video>`로 내려간다 |
| 5 | 소리와 화면의 지연 | 전달에 6–12 ms와 화면 갱신 한 번. 실제 값은 mpv를 끼워야 안다 | 5.6절의 측정과 보정 |
| 6 | `sub-add memory://`의 길이 | Cine가 같은 방식으로 단축키 표를 넣는다. 자막 분량은 모른다 | 임시 파일 |
| 7 | Electron의 공유 텍스처 API | 새 API다. Electron을 올릴 때 바뀔 수 있다 | 이 API를 부르는 곳을 메인과 preload의 파일 하나씩으로 가둔다. 계약 테스트를 둔다 |
| 8 | AppImage 안에서 도우미의 환경 | 확인하지 못했다 | 3단계 |
| 9 | 깨지거나 악의적인 파일 | 도우미가 따로 죽는다. 사용자 설정, 스크립트, 네트워크를 쓰지 않는다 | 필요하면 나중에 도우미를 더 가둔다(seccomp) |
| 10 | 10비트와 HDR | mpv가 8비트 SDR로 바꿔서 넘긴다 | 지금은 그대로 둔다 |
| 11 | 특허 | 6.6절 | 1.2절의 3번 |
| 12 | 3.2절의 측정이 소프트웨어 GL이었다 | 실제 GPU에서는 `<video>`가 HEVC를 재생할 수도 있다 | mpv 엔진이 들어오면 상관없어진다 |

## 부록 A. 실험 파일

전부 `reports/video-player-plan-2026-12-05/probes/`에 있다. 실행 파일로 오인되지 않게 `.txt`를 붙였다.

| 파일 | 무엇 |
| --- | --- |
| `playback-make-clips.sh.txt`, `playback-probe.cjs.txt`, `playback-result.json` | 3.2절. 동영상 32개를 만들고 `<video>`에 넣어 본 것 |
| `smi-github-search.tsv`, `smi-quirks.py.txt`, `smi-ffmpeg-loss.py.txt` | 3.3절. SMI 출처, 변칙 집계, FFmpeg와의 비교 |
| `shared-texture-helper.c.txt`, `shared-texture-main.cjs.txt`, `shared-texture-preload.cjs.txt`, `shared-texture-results.json` | 5.2절의 첫 표. 버퍼 하나를 넘겨 색을 읽어 본 것 |
| `shared-texture-sandbox-*.txt` | 샌드박스 안의 preload와 `contextBridge` |
| `shared-texture-rate-*.txt`, `shared-texture-rate-1080p.json`, `shared-texture-rate-2160p.json` | 5.2절의 둘째 표. 초당 60장 |
| `dmabuf-reopen.py.txt` | `/proc`으로는 버퍼를 다시 열 수 없다는 것 |

돌리는 방법은 이렇다. `electron`은 npm의 실행 스크립트가 아니라 실제 바이너리를 가리켜야 한다. 스크립트를 거치면 물려받은 fd가 사라진다.

```
SETDOWN_TEST_DISPLAY=xwayland SPIKE_OUT=/tmp/out.json \
  bash apps/desktop/scripts/with-isolated-display.sh \
  ./helper3 /dev/dri/renderD128 1920 1080 \
  "$PWD/node_modules/electron/dist/electron" --ozone-platform=x11 ./main3.cjs
```

## 부록 B. Cine의 단축키 전체

`vendor/cine/src/shortcuts.py:27-93`이다. "Setdown" 칸이 비어 있으면 그대로 쓴다.

| 키 | mpv 명령 | Setdown |
| --- | --- | --- |
| `↑` `↓`, 휠 | `add volume ±5` | |
| `k` `p` `Space` | `cycle pause` | |
| `c` | `cycle sub-visibility` | |
| `z` `Z` | `cycle sub`, `cycle sub down` | |
| `Alt+Z` | `cycle secondary-sid` | |
| `Ctrl+Z` | `cycle secondary-sid down` | 뺀다(실행 취소) |
| `a` `A` | `cycle audio`, `cycle audio down` | |
| `j` `l` | `seek ∓10` | |
| `←` `→` | `seek ∓5` | |
| `F11` `f`, 더블클릭, 가운데 클릭 | `cycle fullscreen` | Setdown의 전체 화면 |
| `Esc` | `set fullscreen no` | |
| 마우스 뒤로, 앞으로 | `playlist-prev`, `playlist-next` | 뺀다(탭 기록) |
| 좌우 휠, `Shift`+휠 | `seek ∓5 keyframes` | |
| `=` `+` `-` | `add video-zoom ±0.05` | Setdown의 탭 확대 |
| `Ctrl`+휠 | 포인터 중심 확대 | Setdown의 탭 확대 |
| `,` `.` | `add sub-delay ∓0.1` | |
| `PgUp` `PgDn` | `add sub-pos ∓1` | |
| `G` `F` | `add sub-scale ±0.05` | |
| `m` | `cycle mute` | |
| `Ctrl+-` `Ctrl+=` | `add audio-delay ∓0.1` | 뺀다(앱 확대). ⚙에는 있다 |
| `Ctrl+[` `Ctrl+]` | `frame-step ∓1 seek` | |
| `Ctrl+←` `Ctrl+→` | `add chapter ∓1` | |
| `s` `S` | `screenshot`, `screenshot video` | |
| `i` `I` | 통계, 통계 고정 | |
| `Ctrl+L` | `ab-loop` | |
| `L` | `cycle-values loop-file inf no` | |
| `1` `2` | `add contrast ∓1` | |
| `3` `4` | `add brightness ∓1` | |
| `5` `6` | `add gamma ∓1` | |
| `7` `8` | `add saturation ∓1` | |
| `[` `]` | `multiply speed 1/1.1`, `1.1` | |
| `Backspace` | `set speed 1.0` | |
