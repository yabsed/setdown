# 웹 브라우저로서 빠진 필수 기능

작성일: 2026-11-29 · 조사 보고서 · 기준 `57abb4b` · 코드는 고치지 않았다. 사용자 설정(`~/.config/Setdown`)은 건드리지 않았고, 조사용 임시 프로필을 격리 디스플레이에서 썼다.

범위는 "부가 기능"이 아니라 **브라우저라면 당연히 되어야 하는데 Setdown에서 안 되는 것**이다. 번역, 사용자 스크립트, 탭 그룹, 동기화, Brave식 추가 보호 같은 것은 뺐다(6절).

## 결론

**빠진 필수 기능은 23개다. 17개는 새 화면 없이 고칠 수 있다. 3개는 메뉴 항목이나 설정 하나가 필요하다(12, 17, 23번). 3개는 Electron에 붙일 곳이 없어 지금 구조로는 어렵다(2, 4, 10번).**

1. **웹사이트가 실제로 깨지는 것이 7개다.** `prompt()`가 예외를 던진다. DRM 영상(넷플릭스, 티빙 등)이 재생되지 않는다. 사용자에게 한 번도 묻지 않았는데 알림·카메라 권한 상태가 "거부됨"으로 읽힌다. 패스키는 창이 뜨지 않고 멈춘다. Zoom·Slack 같은 외부 앱 링크가 무시된다. 화면 켜짐 유지가 거부된다. 로컬 파일 열기·저장 API가 거부된다.
2. **브라우저에서 당연히 하는 동작이 안 되는 것이 10개다.** 인증서 오류를 넘어갈 수 없다. `192.168.0.1`처럼 주소만 치면 https로만 가서 실패한다. 폼 결과 페이지에서 새로고침이 아무 일도 하지 않는다. 멈춘 페이지를 알려 주지 않는다. Ctrl+P 인쇄가 없다. 로컬 HTML 파일이 페이지가 아니라 소스 코드로 열린다. 앱을 다시 열면 웹 탭이 돌아오지 않는다. 끊긴 다운로드를 이어 받을 수 없다. 페이지 소스 보기가 없다. 검색 엔진을 바꿀 수 없다.
3. **조용히 다르게 동작하는 것이 6개다.** 영어 맞춤법 검사가 꺼져 있고, `Accept-Language`가 `ko` 하나뿐이고, `alert()` 창이 어느 사이트의 것인지 말하지 않는 것 등이다.
4. **확인해 보니 빠지지 않은 것도 있다.** 페이지 속 PDF, `alert()`/`confirm()`, 마우스 뒤로·앞으로 버튼, 페이지가 부르는 인쇄, H.264/AAC 코덱은 실제 앱에서 동작했다(5절).

판정은 세 가지 근거로 구분했다. **[실행]** 은 빌드한 실제 앱에서 시험 페이지로 확인한 것, **[코드]** 는 코드를 읽어 확인한 것, **[추정]** 은 확인하지 못한 것이다.

## 1. 조사 방법

- **Setdown 쪽**: `apps/desktop/src/main/browser/`, `src/browser-runtime/`, `src/core/browser/` 를 읽었다. 그다음 빌드한 앱을 격리 디스플레이에서 띄우고 로컬 시험 서버의 페이지를 열어, 페이지 안에서 API를 하나씩 불러 결과를 받았다([probe-1](probe-1.mjs.txt), [probe-2](probe-2.mjs.txt), [probe-4](probe-4.mjs.txt), 결과 [results-1.json](results-1.json), [results-2.json](results-2.json), [results-4.json](results-4.json)). Electron은 45.3.3이고 페이지에는 Chrome 156으로 보인다.
- **대화상자는 드라이버 없이 다시 확인했다.** 테스트 드라이버는 `alert()`/`confirm()`에 스스로 답해 버려서 첫 결과가 틀렸다. 그래서 앱을 그냥 실행하고 화면을 찍었다([probe-3](probe-3-plain-launch.mjs.txt)).
- **비교 대상**: `vendor/min`(커밋 `c92079cd`)의 `main/`, `js/`, `pages/` 전체를 훑어 기능 목록을 만들었다. 아래에 인용한 Min 위치 여섯 곳은 직접 열어 확인했다. Chrome의 동작은 내가 아는 내용이고 이번에 실행해 보지는 않았다.
- `vendor/brave-core` 조사는 범위가 "필수 기능"으로 좁혀져 중단했다. Brave가 Chromium에 더하는 것은 대부분 부가 보호다.

## 2. 웹사이트가 실제로 깨지는 것

| # | 빠진 것 | 근거 | 다른 브라우저 | 새 화면 | 고칠 방법 |
| --- | --- | --- | --- | --- | --- |
| 1 | `window.prompt()` | [실행] `Error: prompt() is not supported.` | Chrome은 입력창을 띄운다. Min도 Electron 기본값이라 같은 문제가 있다. | 없음(기존 로그인 대화상자 재사용) | 페이지 preload에서 `prompt`를 바꿔 끼우고 동기 IPC로 대화상자를 띄운다. |
| 2 | DRM 영상 | [실행] `requestMediaKeySystemAccess('com.widevine.alpha')` → `NotSupportedError`. ClearKey는 된다. | Chrome은 Widevine을 싣고 있다. | 없음 | [추정] Electron 공식 빌드에는 Widevine 모듈이 없다. castlabs의 Electron 빌드로 바꾸는 방법이 알려져 있으나 확인하지 않았다. 가장 큰 작업이다. |
| 3 | 묻기 전인데 권한이 "거부됨" | [실행] `Notification.permission` = `denied`. `navigator.permissions.query`가 위치·알림·카메라·마이크·클립보드 읽기 모두 `denied`. 실제 요청은 정상으로 묻는다(요청 후 "Review permissions: Notifications" 표시). | Chrome은 `default`/`prompt`를 돌려준다. | 없음 | `setPermissionCheckHandler`가 "아직 안 물음"을 표현하지 못한다(`browser-permissions.ts:44-52`). 알림은 표시 시점에 다시 요청 핸들러를 거치는지 먼저 확인해야 한다. |
| 4 | 패스키(WebAuthn) | [실행] `navigator.credentials.create/get`이 창 없이 대기하다 끝났다. `isUserVerifyingPlatformAuthenticatorAvailable()` = `false`. 실제 보안 키로는 시험하지 않았다. | Chrome은 기기 선택·PIN 창을 띄운다. | 필요 | [추정] Electron에 이 창을 붙일 API가 없다. 지금 구조로는 어렵다. |
| 5 | 외부 앱 링크 | [코드] `browser-manager.ts:902` 가 `https?:`, `mailto:`, `tel:` 만 넘긴다. `zoommtg:`, `slack:`, `msteams:`, `vscode:`, `magnet:` 등은 조용히 버려진다. | Min은 등록된 앱이 있으면 "Open in <App>?" 을 묻는다(`vendor/min/main/viewManager.js:177-200`). | 없음(이미 있는 확인 창) | `app.getApplicationNameForProtocol(url)` 로 앱이 있는지 보고 같은 확인 창을 쓴다. |
| 6 | 화면 켜짐 유지 | [실행] `navigator.wakeLock.request('screen')` → `NotAllowedError`. | Chrome은 보이는 페이지에 자동 허용한다. | 없음 | Electron 45.3.3의 권한 이름 목록에 `screen-wake-lock`이 있다. `pointerLock`처럼 보이는 탭에 자동 허용한다. |
| 7 | 로컬 파일 열기·저장 API | [코드] `browser-permissions.ts:101-104` 의 `keys()`가 `fileSystem`을 모르므로 거부한다. 실행으로는 확인하지 않았다(파일 선택 창을 조작해야 한다). | Chrome은 파일을 고른 뒤 쓰기 권한을 묻는다. | 없음(기존 권한 요청 방식) | `fileSystem` 권한을 기존 권한 메뉴에 추가한다. |

같은 종류지만 쓰는 사람이 적은 것은 4절의 표로 옮겼다(USB·HID·시리얼 기기, MIDI, 음성 합성·인식, 웹 푸시).

## 3. 브라우저에서 당연히 하는 동작이 안 되는 것

| # | 빠진 것 | 근거 | 다른 브라우저 | 새 화면 | 고칠 방법 |
| --- | --- | --- | --- | --- | --- |
| 8 | 인증서 오류 넘어가기 | [실행] 자체 서명 https 서버 → "The site's certificate could not be verified." 문구뿐이고 계속할 방법이 없다. [코드] `certificate-error` 처리 없음. | Chrome은 "고급 → 계속". Min은 넘어가기는 없고 "다시 시도"가 http로 바꾼다. | 없음(오류 화면의 버튼 하나) | `certificate-error` 이벤트에서 확인을 받고 그 호스트만 이번 실행 동안 허용한다. 로컬 개발 서버, 공유기·NAS 관리 화면이 해당한다. |
| 9 | 주소만 쳤을 때 http로 되돌아가기 | [코드] `core/browser/browser-url.ts:12-14`. `localhost`, `127.0.0.1`, `[::1]` 만 http이고 나머지는 모두 https다. `192.168.0.1`, http만 되는 사이트는 실패한다. 점 없는 이름(`nas`, `printer`)은 구글 검색이 된다. | Chrome은 https를 먼저 해 보고 실패하면 http로 간다. Min은 상위 사이트 목록에 있을 때만 https이고(`vendor/min/js/util/urlParser.js:82-89`), hosts 파일의 이름도 주소로 본다. | 없음 | https 실패 시 같은 주소를 http로 한 번 더 연다. 사설 IP와 hosts 파일 이름을 주소로 인식한다. |
| 10 | 폼 결과 페이지 새로고침 | [실행] POST 결과에서 새로고침 → 서버에 요청이 가지 않고, 묻는 창도 없고, 화면도 그대로다. | Chrome은 "양식 다시 제출 확인"을 묻고 다시 보낸다. | 없음(기존 확인 창) | Electron에 이 확인을 받는 훅이 없다. 방법 조사가 먼저다. |
| 11 | 멈춘 페이지 | [코드] `unresponsive` 처리 없음. [실행] 스크립트가 멈춘 페이지를 클릭하고 17초를 기다려도 아무 표시가 없었다(드라이버가 붙은 실행이라 이벤트 자체는 확인하지 못했다). | Chrome은 "페이지가 응답하지 않음 — 대기 / 종료". Min도 없다. | 없음(기존 확인 창) | `unresponsive` 이벤트에서 묻고 `forcefullyCrashRenderer()` 로 끝낸다. 이미 있는 "This page stopped unexpectedly" 화면으로 이어진다. |
| 12 | 인쇄 명령 | [실행] 페이지가 부른 `window.print()` 는 시스템 인쇄 창을 연다. [코드] 사용자가 누를 방법은 없다. `before-input-event`(`browser-manager.ts:666-689`)에 P가 없고, 메뉴의 "Export as PDF…"는 웹 탭에서 리더 모드일 때만 동작한다(`renderer/app/workspace-controller.ts:720`). | Chrome과 Min 모두 Ctrl+P. Min은 `window.print()`를 실행한다(`vendor/min/js/menuRenderer.js:28-38`). | 메뉴 항목 하나 | Ctrl+P와 File 메뉴 항목에서 `window.print()`를 실행한다. |
| 13 | 로컬 HTML 파일 | [실행] `setdown local.html` → 편집기에 소스 코드로 열린다(아래 그림). [코드] `browserURL()`이 `file:`을 거절한다. Setdown이 "Save web page"로 저장한 파일도 Setdown에서 페이지로 볼 수 없다. | Chrome은 페이지로 그린다. Min은 `.html`, `.mht`, `.pdf` 인자를 `file://` 탭으로 연다(`vendor/min/main/main.js:146-151`). | 없음(이미 있는 "Toggle Viewer / Editor") | HTML 파일의 보기 화면을 웹 탭으로 한다. 로컬 파일 접근 범위는 정해야 한다. |
| 14 | 다시 열었을 때 웹 탭 복원 | [코드] `browser-manager.ts:1416-1417` 주석: "Fresh windows and app launches start empty; old browser-tabs.json files never reopen pages." 앱이 죽었을 때도 돌아오지 않는다. | Chrome은 설정과 충돌 복구가 있다. Min은 30초마다 저장하고 시작 때 복원한다(`vendor/min/js/sessionRestore.js:13-56`). | 없음 | **의도한 결정으로 보인다.** 바꾼다면 이미 쓰고 있는 `browser-tabs.json`을 시작 때 읽는다. |
| 15 | 끊긴 다운로드 | [코드] `browser-downloads.ts:33` 이 재시작 때 진행 중이던 것을 `interrupted`, `resumable: false` 로 만든다. 실패한 것을 다시 받는 명령도 없다(`DownloadCommand`에 `remove`뿐). | Chrome은 이어 받기와 다시 시도가 있다. Min은 Setdown보다 적다(일시정지·목록 없음). | 없음(기존 목록의 버튼) | `session.createInterruptedDownload()` 로 이어 받고, 실패한 것은 같은 주소로 다시 받는다. |
| 16 | 페이지 소스 보기 | [코드] `browserURL()`이 `view-source:`를 거절한다. Ctrl+U도 없다. 개발자 도구는 있다. | Chrome은 Ctrl+U. Min은 `view-source:` 주소를 받는다(`urlParser.js:57-61`). | 없음 | `view-source:https://…` 를 주소로 허용하고 Ctrl+U를 붙인다. |
| 17 | 검색 엔진 선택 | [코드] 구글 검색 주소가 세 곳에 직접 쓰여 있다: `core/browser/browser-url.ts:16`, `main/browser/browser-context-menu.ts:59`, `main/menu/reading-menu.ts:16`. | 모든 브라우저에 설정이 있다. Min은 11개와 사용자 지정(`vendor/min/js/util/searchEngine.js:11-107`). | **필요**(설정 하나) | 설정 값 하나와 세 곳의 공통 함수. |

![로컬 HTML이 소스로 열린 모습](images/local-html-as-source.png)

## 4. 조용히 다르게 동작하는 것, 쓰는 사람이 적은 것

| # | 빠진 것 | 근거 | 새 화면 | 고칠 방법 |
| --- | --- | --- | --- | --- |
| 18 | 영어 맞춤법 검사 | [실행] 한국어 로캘에서 `getSpellCheckerLanguages()` = `["ko"]`. 영어 단어는 검사되지 않는다. | 없음 | `setSpellCheckerLanguages(['ko', 'en-US'])`. |
| 19 | `Accept-Language` | [실행] 요청 머리말이 `ko` 하나. `navigator.languages` = `["ko","ko-KR","ko-KR"]`(중복). Chrome은 `ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7`. | 없음 | `setUserAgent(ua, 'ko-KR,ko,en-US,en')`. `browser-manager.ts:167`에서 둘째 인자를 주지 않는다. |
| 20 | `alert()`/`confirm()` 창의 출처 | [실행] 창에 메시지와 버튼뿐이다. 어느 사이트가 띄웠는지 없고, 둘째부터 "Prevent this app from creating additional dialogs"가 붙는다(아래 그림). 문구가 사이트가 아니라 "이 앱"을 말한다. 체크했을 때 어디까지 막히는지는 시험하지 않았다. | 없음 | 1번과 같은 방식으로 바꿔 끼워 "example.com says"를 붙인다. |
| 21 | 영상·음성 우클릭 메뉴 | [코드] `browser-context-menu.ts:35` 가 `mediaType === 'image'` 만 다룬다. 영상 저장, 영상 주소 복사, PIP(화면 속 화면)가 없다. PIP API 자체는 켜져 있다([실행] `pictureInPictureEnabled` = `true`). | 없음(기존 메뉴) | Min은 PIP를 메뉴에서 실행한다(`vendor/min/js/webviewMenu.js:24-33`). |
| 22 | "Save Link As…"가 묻지 않음 | [코드] `downloadURL()` 뒤 `will-download`(`browser-manager.ts:174-192`)가 Downloads에 바로 저장한다. 일반 다운로드를 묻지 않고 저장하는 것은 주석에 적힌 의도이고 Chrome 기본값과 같다. 다른 것은 이름이 "As…"인 이 두 메뉴뿐이다. Chrome은 여기서 위치를 묻는다. | 없음 | 이 두 메뉴에서 온 다운로드만 저장 창을 띄운다. |
| 23 | 클라이언트 인증서 | [코드] `select-client-certificate` 처리 없음. Electron 문서상 처리하지 않으면 저장소의 첫 인증서를 묻지 않고 쓴다. 실행으로는 확인하지 않았다. | 선택 메뉴 | 화면 공유 선택과 같은 메뉴 방식으로 고르게 한다. |

![드라이버 없이 띄운 confirm()과 alert()](images/alert-confirm-plain-launch.png)

쓰는 사람이 적어 필수로 보지 않았지만, 같은 원인으로 안 되는 것:

| 것 | 근거 | 비고 |
| --- | --- | --- |
| USB·HID·시리얼 기기 | [실행] `No device selected` / 기기 0개 / `No port selected`. 고르는 창이 없다. | 키보드 설정 사이트, 보드 플래시 도구. `select-usb-device` 등의 이벤트로 가능하다. |
| MIDI | [실행] `Permission to use Web MIDI API was not granted.` | 권한 이름을 추가하면 된다. |
| 음성 합성 | [실행] 목소리 0개. 격리 환경의 결과이고 실제 데스크톱에서는 확인하지 않았다. | [추정] Linux는 `--enable-speech-dispatcher` 가 필요하다. |
| 음성 인식 | [실행] 시작되지 않는다. | 구글 API 키가 필요해 어렵다. |
| 웹 푸시(닫힌 사이트의 알림) | [실행] 서비스 워커는 등록되나 푸시 권한은 `denied`. | [추정] Electron에 푸시 서비스가 없다. 어렵다. |
| 백그라운드 동기화, 저장소 유지 요청 | [실행] `background-sync`와 `persistent-storage` 권한 상태가 `denied`, `navigator.storage.persist()` = `false`. 동기화 등록 자체는 시험하지 않았다. | Chrome은 묻지 않고 허용하거나 스스로 정한다. 권한 이름을 추가하면 된다. |
| 주소·카드 자동 채우기 | [코드] 비밀번호만 있다. | Min에도 없다. 직접 만들어야 하고 화면이 필요하다. |
| 사생활 보호 탭 | [코드] 없음. | Min은 탭마다 메모리 세션을 쓴다(`vendor/min/js/webviews.js:193-201`). 명령 하나가 필요하다. |
| 검색어 제안 | [코드] 주소창 제안은 기록과 북마크뿐이다. | Min은 엔진의 제안 주소를 쓴다. 입력이 엔진으로 전송된다. |
| 링크 위에 올렸을 때 주소 표시 | [코드] `update-target-url` 처리 없음. | 작은 표시 영역이 필요하다. |
| 사이트별 확대 기억 | [코드] 확대는 탭 단위다(`zoom.tabFactor(page.id)`). | Min도 기억하지 않는다. |
| 터치패드 두 손가락 뒤로·앞으로 | [코드] 없음. | Min은 직접 구현했다(`vendor/min/js/webviewGestures.js`). |
| Ctrl+L | [코드] `test/e2e/browser/focus.spec.ts:354` 가 단축키가 없음을 검사한다. | **의도한 결정이다.** |

## 5. 확인했고, 빠지지 않은 것

코드에 처리가 보이지 않아 의심했지만 실제 앱에서는 동작한 것들이다.

| 것 | 결과 |
| --- | --- |
| 페이지 속 PDF(`iframe`, `embed`, `object`) | [실행] Chromium의 PDF 보기로 셋 다 그려졌다. 다운로드로 빠지지 않았다. ![](images/embedded-pdf.png) |
| `alert()`, `confirm()` | [실행] 드라이버 없이 실행하면 창이 뜨고 답이 페이지로 돌아간다(`confirm` → `true`). |
| 마우스 뒤로·앞으로 버튼 | [실행] X 버튼 8번 클릭으로 앞 페이지로 돌아갔다. |
| 페이지가 부르는 인쇄 | [실행] 시스템 인쇄 창이 열렸다. ![](images/print-dialog.png) |
| 코덱 | [실행] H.264, AAC, AV1, VP9, Opus, MP3, FLAC 재생 가능. HEVC와 AC-3는 불가. |
| 서비스 워커, 저장소 접근, 클립보드 쓰기 | [실행] 동작. |
| 공개 사이트가 이 컴퓨터의 프로그램에 접속 | [실행] `https://example.com` 페이지에서 `http://127.0.0.1:포트`와 `http://localhost:포트`로 보낸 요청이 둘 다 답을 받았다. |
| 소리 출력 장치 | [실행] 출력 장치가 목록에 나오고 `setSinkId('default')`가 성공했다. |
| 알림·카메라·마이크·위치·클립보드 읽기·화면 공유 요청, HTTP 로그인, 팝업, 전체 화면, `beforeunload`, 다운로드 일시정지·재개, 찾기, 확대, 기록·북마크, 비밀번호 저장, 기본 브라우저 등록 | [코드] 구현과 실제 앱 테스트(`test/e2e/browser/`)가 있다. 이번에 다시 실행하지는 않았다. |

Min과 비교하면 Setdown이 더 갖춘 것이 많다. Min은 위치·클립보드 읽기·화면 공유를 모두 거부하고, 권한을 기억하지 않고, 다운로드 일시정지와 목록이 없고, `beforeunload`를 묻지 않는다.

## 6. 부가 기능으로 보고 뺀 것

페이지 번역, 사용자 스크립트, 탭 그룹(Min의 task), 탭 복제·고정, 전체 텍스트 기록 검색, 북마크 태그, `!` 명령, 계산기, 추적 매개변수 제거, 지문 방지, 서드파티 쿠키 차단, DNT/GPC, 동기화, 프로필, 캐스트, 읽기 목록.

## 7. 확인하지 못한 것

- DRM을 실제로 붙이는 방법(2번)과 패스키가 정말 불가능한지(4번)는 Electron 쪽 자료를 읽지 않고 내가 아는 내용으로 썼다.
- 로컬 파일 API(7번)와 클라이언트 인증서(23번)는 코드와 문서로만 판단했다.
- 멈춘 페이지에서 `unresponsive` 이벤트가 실제로 오는지는 드라이버 없이 다시 봐야 한다.
- 알림을 눌렀을 때 그 탭이 앞으로 오는지, 멈춘 탭이 닫히는지는 시험하지 않았다.
- 시험은 Linux X11 격리 디스플레이에서만 했다. Windows와 macOS는 보지 않았다.
