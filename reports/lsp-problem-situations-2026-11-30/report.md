# Setdown 언어 도구(LSP) 문제 상황 조사와 수정

작성일: 2026-11-30 · 조사와 구현 보고서 · 기준 `d0fde84`와 그 위의 커밋하지 않은 수정

요청은 "언어 도구를 쓰다가 만날 수 있는 여러 문제 상황에 Setdown이 잘 대응하는지 깊이 조사하고, 이상적이지 않으면 고쳐라"였다. 기준이 되는 사람은 VS Code에서 확장을 설치할 줄만 아는 사람이다. 목표는 넷이다. 배우지 않고 쓸 수 있을 것, 골치 아픈 에러가 애초에 생기지 않을 것, 생기면 원인을 읽을 수 있을 것, 그러면서 전문가용 기능은 남을 것.

## 결론

1. **두 가지 방법으로 조사했다.** 코드를 여섯 영역으로 나눠 읽어 문제 87건을 찾았고(부록 A), 실제 앱에 고장을 주입해 32개 상황을 돌렸다(1절). 실제 실행이 코드 읽기보다 훨씬 많은 것을 알려 줬다. 가장 심각한 결함 셋은 실행해 보고서야 드러났다.
2. **실행으로 확인한 큰 결함을 고쳤고, 고친 빌드로 같은 상황을 다시 돌려 확인했다**(2절). 보고도 고치지 않은 것은 4절 5에 따로 적었다. 큰 것 다섯 가지:
   - 컴퓨터에 있던 응답 없는 프로그램 때문에 Rust 지원이 5분 44초 동안 "Reconnecting…"을 돌다 실패하고, Setdown이 가진 멀쩡한 사본은 끝내 쓰지 않았다. 지금은 42초 만에 자체 사본으로 넘어가 동작한다.
   - Go 도구(gopls)가 죽어도 화면은 계속 "✓ Working"이었고 오타에 밑줄이 생기지 않았다. 지금은 알아채고 다시 시작한다.
   - 내려받은 프로젝트 폴더 안의 설정 파일이 지정한 프로그램이, `.go` 파일을 여는 것만으로 실행됐다. 지금은 실행되지 않는다.
   - 설정 파일의 값 하나가 잘못되면 모든 언어가 멈추고 내부 에러 문장이 보였다. 지금은 기본값으로 동작하고, 원래 파일은 옆에 보존하고, 그 사실을 알린다.
   - 네트워크가 없으면 `tcp connect error: Network is unreachable (os error 101)` 같은 원문이 보였고, 연결이 돌아와도 아무 일도 없었다. 지금은 "이 컴퓨터가 다운로드 서버에 닿지 못했다. 연결이 돌아오면 다시 시도한다"고 말하고, 연결이 돌아오거나 창으로 돌아오면 다시 시도한다. 문장은 실제 앱에서 확인했고, 다시 시도하는 부분은 단위 테스트로만 확인했다.
3. **남긴 것이 더 많다.** 87건 가운데 21건을 고쳤고 13건은 일부만 고쳤고 53건은 남겼다(4절, 부록 A). 고친 것은 실행으로 확인됐거나 확실한 것, 그리고 제품 결정 없이 고칠 수 있는 것이다. 남긴 것은 Rust 헬퍼 프로세스를 고쳐야 하는 것, 결정이 필요한 것, 실제로 문제인지 아직 확인하지 못한 것이다. 결정이 필요한 것은 세 가지다(4절 1).
4. **검증**: 타입 검사 통과, 단위 테스트 2327개 전부 통과, 고친 빌드로 21개 상황을 실제 앱에서 다시 확인. 수정 일곱 가지는 단위 테스트로만 확인했다(5절).

수정은 커밋하지 않았다. 설치해 쓰는 앱에는 `npm run install:linux`를 해야 반영된다.

## 1. 어떻게 조사했나

### 코드 읽기

| 영역 | 본 것 | 찾은 문제 |
| --- | --- | --- |
| 화면의 말 | 상태 칩, 문서 패널, 사이드 패널이 각 상태에서 보여 주는 문장과 버튼 | 13 |
| 프로젝트 | 프로젝트 폴더 판정, 의존성 없음, 환경(Python, Node, Java), 신뢰 | 16 |
| 도구 구하기 | 다운로드, 설치, 오프라인, 프록시, 저장 공간, 버전 | 19 |
| 도구의 일생 | 시작, 응답 없음, 죽음, 재시작, 종료 | 12 |
| 기능 | 이름 바꾸기, 정의로 이동, 빠른 수정, 서식, 파일 작업 | 14 |
| Zed 엔진과 설정 | Zed 프로젝트 엔진, 설정 파일, 헬퍼 프로세스 | 13 |

합계 87건이다. 같은 문제가 두 영역에서 따로 잡힌 경우가 몇 건 있다(Node 다운로드 실패, Zed 엔진의 로그).

### 실제 앱에 고장 주입

실제 Electron 앱을 숨긴 화면에서 띄우고, 실제 오픈소스 프로젝트(walkdir, cobra, p-queue)의 파일을 열고, 고장을 하나씩 넣은 뒤 화면의 문장과 버튼을 시간 순으로 적었다. 도구는 `apps/desktop/.probe/lsp-faults.spec.ts`와 `lsp-faults-run.sh`이고 기록은 `target/validation/lsp-faults-2026-11-30/<상황>/`에 있다. 수정 전 빌드로 한 번(`before`), 수정 후 빌드로 다시(`after`, `after2`, `after3`, `offline-prepared`) 돌렸다.

넣은 고장: 응답하지 않는 프로그램, 바로 끝나는 프로그램, 도구를 반복해 죽이기, 다운로드 꺼짐, 깨진 설정 파일, 쓸 수 없는 도구 폴더, 설치되지 않은 의존성(TypeScript, Python, Go, Rust), 프로젝트가 지정한 프로그램, Go 없음, 네트워크 없음(Rust, Go, JSON, Lua), 무효한 GitHub 토큰, 거절되는 이름 바꾸기.

## 2. 실제 실행으로 확인한 것: 수정 전과 후

화면에 보인 문장을 그대로 옮겼다. 대괄호는 버튼이다.

| 상황 | 수정 전 | 수정 후 |
| --- | --- | --- |
| 컴퓨터에 응답 없는 `rust-analyzer`가 있다 | 344초 동안 "Reconnecting…" 뒤 "Rust support can't start." [Show log] [Try again]. 자체 사본은 쓰지 않음 | 42초에 "✓ Working". 찾은 프로그램 둘을 20초씩 기다린 뒤 자체 사본으로 넘어감 |
| gopls 프로세스가 죽는다 | 20초 뒤에도 "✓ Working". 프로세스 없음. 오타에 밑줄 없음 | 다음 요청에서 알아채고 "Reconnecting…", 1초 뒤 재시작. 오타에 밑줄 생김 |
| 프로젝트의 `.zed/settings.json`이 gopls 프로그램을 지정한다 | 파일을 열자 그 프로그램이 4번 실행됨. "Couldn't download Go support. initializing server gopls, id 3: Server reset the connection" | 실행되지 않음. Setdown의 gopls로 "✓ Working" |
| `language-servers.json`의 값 하나가 잘못됐다 | 모든 언어 중단. "Error: Error invoking remote method 'language:environment': Error: Invalid language server options." | 기본값으로 "✓ Working". 사이드 패널: "Your language settings could not be read, so the defaults are in use. The file was kept as language-servers.unreadable-2026-11-30-08-48-15.json in …" |
| Go가 설치되지 않았다 | "Go support can't start. Could not install the Go language server `gopls`, because `go` was not found." [Show log] [Try again] | "Go support needs Go. Go was not found." [How to install ↗] [Show log] |
| 다운로드가 꺼져 있고 rustup의 빈 껍데기 프로그램만 있다 | "Rust support can't start. error: Unknown binary 'rust-analyzer' in official toolchain 'stable-x86_64-unknown-linux-gnu'." [Show log] [Try again] | "Rust support isn't installed. Downloads are off." [Install Rust support] |
| 도구를 두는 폴더에 쓸 수 없다 | "Couldn't download Rust support. no language server download dir defined" | "Couldn't set up Rust support. Setdown could not write to the folder it keeps language tools in. The disk may be full, or the folder may not be writable." [Try again] |
| 네트워크 없음, Rust | "Couldn't download Rust support. error fetching latest release: error sending request for url (…): client error (Connect): tcp connect error: Network is unreachable (os error 101)" | "Couldn't download Rust support. This computer could not reach the download server. Setdown tries again when the connection is back." [Try again] |
| 네트워크 없음, Go | "Couldn't set up Go support. gopls was not installed: go install … failed…" | 위와 같은 문장 |
| 네트워크 없음, JSON | 20초가 지나도 "Setting up JSON support…"과 "Reconnecting… Attempt 2 of 3" 반복 | 9초에 위와 같은 문장. 재시도를 세 번 돌지 않음 |
| 환경의 `GITHUB_TOKEN`이 무효다 | GitHub의 401 JSON 원문 | "Couldn't download Rust support. GitHub refused the request. An access token in this computer's environment (GITHUB_TOKEN) may have expired, or too many requests were made. Try again later." |
| TypeScript 프로젝트에 패키지가 설치되지 않았다 | 이유 문장은 프로젝트 폴더가 Git 저장소의 맨 위일 때만 나왔고, 버튼은 "Choose TypeScript…"였다(코드로 확인) | "9 imports were not found, so results here are incomplete. This project's packages are not installed yet: it lists dependencies and has no node_modules folder. "npm install" installs them." [Run npm install] [Show problems]. 버튼을 누르면 터미널 탭이 열리고 `npm install`이 돈다 |
| 도구가 이름 바꾸기를 거절한다 | 아무 일도 없고 아무 말도 없음(코드로 확인) | 커서 자리에 도구의 말 그대로: "Invalid name \`1abc\`: not an identifier". 키워드에서 F2: "No references found at position" |
| 사이드 패널의 Ready 목록 | "YAML"이 다섯 번, `gomod` `gotmpl` `gowork` `rshtml` `json-ld` `docker-bake` 같은 내부 이름 | 이름마다 한 번: CSS, Dockerfile, Go, HTML, Java, …, YAML |
| 사이드 패널의 Needs attention | 다운로드 실패는 목록에 없음. 문서는 실패라는데 패널은 조용함 | "Rust · Couldn't download Rust support. Fix ›" |

고칠 필요가 없던 것도 확인했다. 정상 상태의 Rust는 1.2초에 준비된다. 사람이 지정한 프로그램이 바로 끝나면 "It is set to run …, which did not start as a language tool." [Use automatic setup]이 나온다. 컴퓨터의 프로그램이 바로 끝나면 1.7초 만에 자체 사본으로 넘어간다. 도구를 세 번 죽이면 세 번 모두 1~5초에 복구하고, 네 번째에 "Rust support stopped unexpectedly." [Restart]로 멈춘다. 빈 프로필에서 JSON 파일을 처음 열면 12초에 준비된다. 이미 설치된 도구는 네트워크가 없어도 돈다. Rust 1.6초, TypeScript 1.7초, Python 2.2초, Go 2.7초에 준비된다. JSON만 10초가 걸린다. 설치돼 있는데도 네트워크를 먼저 시도하고, 그동안 "Setting up…"을 보인다. 이것은 고치지 않았다.

## 3. 고친 것

### 에러가 애초에 생기지 않게

- **컴퓨터에서 찾은 프로그램이 응답하지 않으면 한 번만 기다리고 자체 사본으로 넘어간다.** 전에는 후보마다 20초씩 세 번 시도했고, 제쳐 둔 프로그램 목록이 하나만 기억해서 첫 프로그램으로 되돌아갔다. rustup은 구성 요소가 없으면 PATH의 다음 `rust-analyzer`로 넘기기 때문에 고장 난 프로그램 하나가 둘로 보인다. 이제 제쳐 둔 것을 모두 건너뛴다.
- **시작을 기다리는 시간이 20초에서 120초가 됐다.** Zed의 기준이다(`vendor/zed/crates/lsp/src/lsp.rs`). 큰 프로젝트의 Java 같은 도구가 느리다는 이유로 고장 취급을 받지 않는다. 대신 넘어갈 자체 사본이 있는 경우에만 20초다. 15초가 지나면 "Starting… Still waiting for the tool to answer."라고 말한다. 시간 안에 답이 없으면 세 번 더 시도하지 않고 "…is taking too long to start." [Try again]을 보인다.
- **다운로드가 꺼져 있어도 고장 난 프로그램은 제쳐 둔다.** 자체 사본이 이미 있으면 그것을 쓰고, 없으면 설치 버튼을 준다.
- **도구가 답하지 않아도 파일 이름 바꾸기, 만들기, 지우기는 진행된다.** 전에는 느린 도구 하나가 탐색기의 파일 작업을 막았다. 5초를 기다린 뒤 그 도구의 import 수정 없이 진행한다. Zed와 VS Code가 그렇게 한다.
- **깨진 설정 파일이 모든 언어를 멈추지 않는다.** 저장된 도구 목록 파일도 같다.
- **프로젝트 폴더의 설정 파일이 지정한 프로그램은 실행하지 않는다.** 그런 프로젝트는 Setdown의 자체 클라이언트가 맡고, 문서 패널이 그 사실을 알린다. 쓰려면 Language Support에서 직접 고른다.

### 에러가 생기면 원인을 읽을 수 있게

- **다운로드 실패를 세 가지 원인으로 나눠 말한다.** 연결 없음, 폴더에 쓸 수 없음, GitHub이 거절함. 실패 문장의 실제 단어에서 읽는다. 원문은 로그에 남는다.
- **바깥에서 해결해야 하는 일은 돌아오면 다시 본다.** 런타임이 없거나 연결이 없을 때, 창이 다시 활성화되거나 연결이 돌아오면 스스로 다시 시도한다. 전에는 Go를 설치하고 돌아와도 직접 재시작해야 했다.
- **Go가 없으면 "Go가 필요하다"와 설치 안내를 준다.**
- **셸 설정을 읽지 못했으면 그렇게 말한다.** 바탕화면에서 시작한 Setdown은 Go나 Java를 셸을 통해서만 안다. 셸이 10초 안에 답하지 않으면 "Go was not found." 옆에 "Your shell took more than ten seconds to start, so a program that only it puts in place was not looked for."를 붙인다. 기다리는 시간은 5초에서 VS Code의 10초로 늘렸다.
- **내부 에러 문장을 걷어 냈다.** 언어 화면 아홉 곳이 `Error: Error invoking remote method …` 대신 이유만 보인다. Zed가 하는 "restart Zed to retry"라는 말도 뺐다. 그 경우 다시 시도하면 Setdown이 헬퍼 프로세스를 새로 띄운다.
- **버튼이 원인에 맞는다.** 시작 실패에는 [Try again]이 먼저다. 패키지가 없으면 [Run npm install]이다. 패키지 관리자는 프로젝트가 정한 것을 쓴다(`packageManager` 항목, 그다음 잠금 파일. pnpm, yarn, bun).

### 조용히 실패하던 기능

- **이름 바꾸기가 거절되면 도구의 이유가 커서 자리에 보인다.**
- **"물어볼 수 없었다"와 "없다"를 구별한다.** 정의로 이동, 참조 찾기, 서식처럼 사람이 키를 눌러 요청한 기능은 도구가 답하지 않으면 "… did not answer in time."을 커서 자리에 보인다. 전에는 "No definition found"와 구별되지 않았다. 호버나 자동완성처럼 편집기가 스스로 묻는 것은 조용하다.
- **편집기의 알림이 보인다.** 빠른 수정이나 서식이 실패하면 Monaco는 알림을 콘솔에만 썼다. 이제 커서 자리에 보인다.

### Zed 엔진

Go, JSON, YAML, CSS, HTML, Dockerfile 도구는 Zed의 프로젝트 엔진이 돌린다.

- **도구가 스스로 끝나면 알아챈다.** Zed는 그 일에 이벤트를 보내지 않고, 이후의 요청을 "server shut down"으로 실패시킬 뿐이다. 첫 실패를 도구의 끝으로 받아들이고 1, 3, 5초 뒤에 최대 세 번 다시 시작한다. 한계가 있다. 죽은 뒤 첫 요청이 있을 때까지는 "Working"으로 보인다. 타이핑이나 호버가 곧 요청을 만든다.
- **시작한 뒤의 실패를 다운로드 실패라고 하지 않는다.**
- **연결이 없을 때 재시도를 세 번 돌지 않고 바로 원인을 말한다.**

### 사이드 패널

- **Needs attention이 문서와 같은 말을 한다.** 설치에 실패한 도구도 나온다.
- **Ready 목록이 이름마다 한 번이다.**

## 4. 남긴 것

### 1. 결정이 필요한 것

1. **신뢰.** 프로젝트 폴더의 파일을 여는 것만으로 그 프로젝트의 코드가 실행될 수 있다. Rust는 빌드 스크립트와 매크로를 돌리고, Python은 프로젝트 `.venv`의 인터프리터를 쓰고, TypeScript는 프로젝트의 `node_modules/typescript`를 쓰고, 프로젝트의 `.zed/settings.json`은 도구의 옵션으로 명령을 바꿀 수 있다. VS Code는 "이 폴더를 신뢰하는가"를 먼저 묻는다. Setdown은 묻지 않는다. 이번에는 가장 직접적인 길(프로그램 지정) 하나만 막았다. 물을지, 무엇을 막을지는 제품 결정이다. 권고: 처음 여는 폴더에서 한 번 묻고, 답하기 전에는 프로젝트 코드를 실행하지 않는 방식으로 도구를 돌린다.
2. **도구가 돌지 않을 때 칩이 평소와 같다.** Setdown이 설치할 수 없는 언어이거나 분석이 꺼져 있으면 칩은 언어 이름만 보인다. 밑줄이 없는 파일이 실수가 없는 파일로 읽힌다. "Swift · Not installed" 같은 중립 단어를 붙이는 안이 있다. 11월 18일 설계에서 이 경우는 조용히 두기로 정했기 때문에 손대지 않았다. 권고: 색은 그대로 두고 단어만 붙인다.
3. **Python 환경 만들기.** 환경이 없는 Python 프로젝트는 "13 imports were not found…" [Choose Python environment…]을 보인다. 고를 환경이 없는 사람에게는 막다른 길이다. 환경을 만들고 패키지를 설치하는 버튼을 줄 수 있다. Setdown이 프로젝트 폴더에 `.venv`를 만들고 `pip install`을 돌려도 되는지가 결정이다. 권고: TypeScript의 [Run npm install]처럼 명령을 터미널에 넣어 사람이 보는 앞에서 돌린다.

### 2. Rust 헬퍼 프로세스를 고쳐야 하는 것

이번에는 Rust 코드를 고치지 않았다. 빌드가 무겁고, TypeScript 쪽에서 풀 수 있는 것을 먼저 풀었다.

- **Zed 엔진 도구의 로그와 말이 사람에게 닿지 않는다.** [Show log]가 비어 있고, gopls가 사람에게 하는 말과 질문이 버려진다. 남은 것 가운데 가장 크다.
- **헬퍼가 요청을 한 번에 하나씩 처리한다.** 한 언어의 다운로드가 다른 언어의 시작을 막는다.
- **찾은 프로그램을 점검하는 데 시간 제한이 없다.** 점검에서 멈추는 프로그램은 설치를 최대 30분 붙잡는다.
- **무효한 `GITHUB_TOKEN`을 빼고 다시 시도하지 않는다.** 문장은 읽을 수 있게 됐지만 스스로 해결하지는 않는다.
- **파일이 열려 있는 동안 프로젝트에 설정 파일이 생기는 경우**는 프로그램 지정을 막지 못한다. 파일을 열 때 이미 있는 경우만 막는다.

### 3. 문제인지 아직 확인하지 못한 것

코드로는 문제로 읽히지만 실행해 확인하지 않았다. 고치기 전에 재현부터 해야 한다.

- 도구가 시작한 자식 프로그램이 도구와 함께 끝나지 않을 수 있다. 종료에 0.5초만 준다.
- 글자를 칠 때마다 에러 밑줄이 사라졌다가 돌아올 수 있다. 느린 도구에서는 몇 초 동안 사라져 있을 수 있다.
- 바쁜 도구가 답하지 않은 요청 64개가 쌓이면 죽은 것으로 취급될 수 있다.
- 설치된 도구가 환경 전체를 열쇠로 저장돼, 다른 프로젝트에서 다시 내려받을 수 있다.

### 4. 그 밖

진행률이 없다("Downloading…"뿐이고 크기도 시간도 없다). 손상된 설치를 고치거나 다시 내려받는 방법이 없다. 프록시 뒤에서 세 가지 네트워크 경로가 각자 실패한다. 프로젝트 폴더 판정이 틀리는 경우가 있다(Java와 Kotlin의 중첩 빌드 파일, Python 모노레포, 폴더 없이 연 파일 하나). 첫 단계 아래의 말이 어렵다(root, server, binary). 문제를 넘겨 줄 "보고서 복사"가 없다. 전체 목록은 부록 A에 있다.

### 5. 이번 수정의 알려진 한계

- **사람이 직접 지정한 프로그램이 응답하지 않으면 실패 문장까지 2분이 걸린다.** 전에는 21초였다. 시작 대기를 120초로 늘린 결과다. 실제로 돌려 보면 15초부터 "Starting… Still waiting for the tool to answer. Large tools and busy computers can need a minute or two."가 보이고, 121초에 "Rust support can't start. It is set to run …, which did not start as a language tool." [Use automatic setup] [Show log]가 나온다. 지정한 프로그램에만 짧은 시간을 줄 수도 있다. Zed를 따라 120초로 뒀다.
- **Python, Go, Rust의 의존성 없음**은 관찰만 했다. Python은 "13 imports were not found, so results here are incomplete." [Choose Python environment…]이었다. Go는 29초에도 "Analyzing…"이었고, Rust는 "rust-analyzer has a message." [Read…]였다. 그 메시지의 내용은 확인하지 못했다.
- **설치된 JSON 도구가 네트워크 없이 10초 걸린다.** 다른 언어는 3초 안이다.
- **죽은 gopls를 알아채는 것은 다음 요청 때다.** 그 사이에는 "Working"으로 보인다.

## 5. 검증

| 검사 | 결과 |
| --- | --- |
| `npm run typecheck` | 오류 0 |
| `npx vitest run` | 281개 파일, 2327개 테스트 전부 통과 |
| 실제 앱, 수정 후 재실행 | 21개 상황에서 2절의 문장 확인 |
| `npm run test:preview-contract` | 단위 1462개 통과. 실제 앱 481개 가운데 477개 통과, 4개 실패(아래) |

계약 게이트의 실패 넷은 언어 도구 수정과 관계가 없다.

| 테스트 | 판단 |
| --- | --- |
| `language/language-registry.spec.ts:311` | 이전부터 어떤 변경에서도 실패한다. npm 프로필 테스트이고 고칠 방향이 결정을 기다린다 |
| `preview/preview-reading-tools.spec.ts:34` | 이전부터 실패한다. 테스트의 선택자가 낡았다 |
| `notebook/notebook.spec.ts:69` | 깨끗한 빌드에서도 넷에 한 번꼴로 실패하는 테마 색 테스트 |
| `workspace/folder-drag.spec.ts:64` | 웹 탭 제목이 5초 안에 뜨지 않았다. 혼자 네 번 다시 돌려 세 번 통과했다. 컴퓨터가 바쁠 때 실패하는 것으로 이미 알려진 테스트다 |

단위 테스트로만 확인하고 실제 앱에서는 확인하지 못한 수정:

1. 도구가 답하지 않을 때 파일 작업이 진행되는 것
2. "… did not answer in time."이 커서 자리에 보이는 것
3. 빠른 수정과 서식의 실패 알림
4. "… is taking too long to start." 문장. 120초 대기와 "Still waiting…"은 실제 앱에서 확인했다
5. 창이 돌아오거나 연결이 돌아올 때 다시 시도하는 것
6. 기억된 Node 다운로드 실패 뒤에 헬퍼를 새로 띄우는 것
7. 셸 설정을 읽지 못했다는 문장. 실제 실행을 시도했지만 상황을 제대로 만들지 못했다. 없는 셸 경로를 주자 Zed 헬퍼가 계정의 원래 셸을 읽어 Go를 찾았다.

실제 실행이 단위 테스트가 놓친 것을 하나 잡았다. "Still waiting…" 문장은 문장을 만드는 함수의 테스트를 통과했지만 화면에는 나오지 않았다. 패널이 그 자리에 자체 문구 "Starting…"을 쓰고 있었다. 고친 뒤 다시 돌려 확인했다.

문서 `docs/language-support.md`를 바뀐 동작에 맞췄다. Java가 21 이상을 요구한다고 적혀 있던 것도 코드의 실제 값인 25로 고쳤다.

## 부록 A. 코드 읽기 87건의 처리

**고침** 21, **일부** 13, **남김** 53.

### 화면의 말

| # | 문제 | 처리 |
| --- | --- | --- |
| 1 | 도구가 이름을 댄 전제 조건(Go)이 설명 없는 실패로 보임 | 고침 |
| 2 | "How to install ↗" 뒤에 사람을 다시 데려오는 것이 없음 | 고침 |
| 3 | 보여 줄 것이 없는 곳에서 "Show log"를 권함, 넘겨 줄 방법이 없음 | 일부. 버튼 순서만 |
| 4 | 내부 에러 문장이 그대로 화면에 나옴 | 일부. 분류되지 않은 실패는 원문이 남음 |
| 5 | "돌지 않음"과 "문제 없음"이 같아 보임 | 남김. 결정 필요 |
| 6 | 몇 초를 넘는 기다림에 말이 없음 | 일부. 15초 뒤 한 문장 |
| 7 | 원인과 맞지 않는 버튼 | 고침 |
| 8 | 사이드 패널이 문서와 다른 말을 함 | 고침 |
| 9 | 도구가 한 말이나 질문이 사라질 수 있음 | 남김 |
| 10 | 한 가지를 여러 이름으로 부름 | 남김 |
| 11 | 사람이 보는 곳에서 문제를 알리지 않음 | 일부. 요청한 기능은 커서 자리에 |
| 12 | 분류는 영어를 읽는데 도구 출력은 시스템 언어를 따름 | 남김 |
| 13 | 전문가의 막다른 길 | 남김 |

### 프로젝트

| # | 문제 | 처리 |
| --- | --- | --- |
| 1 | `node_modules` 없는 JS/TS: 이유 문장이 거의 안 나오고 버튼이 틀림 | 고침 |
| 2 | 환경 없는 Python 프로젝트: 고칠 수 없는 목록 | 남김. 결정 필요 |
| 3 | 대부분의 언어에 "찾지 못함" 감지가 없음 | 남김 |
| 4 | 셸 환경 읽기 실패가 보이지 않음 | 고침. nushell 같은 셸은 여전히 읽지 못함 |
| 5 | Java, Kotlin: 가장 가까운 빌드 파일이 이김 | 남김 |
| 6 | Python 모노레포: 위쪽의 `.venv`를 찾지 못함 | 남김 |
| 7 | 파일 하나가 폴더 전체를 프로젝트로 만듦(홈, 다운로드) | 남김 |
| 8 | 틀린 프로젝트 폴더를 고치려면 용어를 알아야 함 | 남김 |
| 9 | Zed 엔진: gopls와 Zed의 말이 버려짐 | 남김. Rust |
| 10 | 신뢰: 파일 하나를 열면 실행될 수 있는 것 | 일부. 프로그램 지정만 |
| 11 | 파일 감시 실패가 조용함 | 남김 |
| 12 | 깨진 빌드 파일을 삼킴 | 남김 |
| 13 | CMake, Meson 밖의 C/C++ | 남김 |
| 14 | Go, Rust 도구 모음이 없을 때 문장이 없음 | 일부. Go만 |
| 15 | 큰 프로젝트의 고정 한도 | 남김 |
| 16 | 먼저 생성해야 하는 코드 | 남김 |

### 도구 구하기

| # | 문제 | 처리 |
| --- | --- | --- |
| 1 | 연결 없음: 개발자용 문장, 연결이 돌아와도 아무 일 없음 | 고침 |
| 2 | 실패한 Node 다운로드를 기억함, "restart Zed" | 고침 |
| 3 | JSON, CSS, HTML, YAML이 Node 다운로드를 기다림 | 남김. 처음 12초 |
| 4 | 다운로드 하나가 다른 언어를 모두 막음 | 남김. Rust |
| 5 | 진행 표시가 "Downloading…"뿐 | 남김 |
| 6 | GitHub 한도나 낡은 토큰이 JSON 원문으로 보임 | 일부. 문장만 |
| 7 | 손상된 설치를 고치지 않음, 다시 내려받기 없음 | 남김 |
| 8 | 도구 모음이 없으면 막다른 길 | 일부. Go만 |
| 9 | 설치된 도구가 환경 전체를 열쇠로 저장됨 | 남김. 미확인 |
| 10 | 프록시, TLS 검사 | 남김 |
| 11 | 실패한 설치가 Language Support에 흔적을 남기지 않음 | 일부. 흔적은 남김, 지우기는 없음 |
| 12 | 이 컴퓨터용 빌드가 없는데 "Try again" | 남김 |
| 13 | 헬퍼 둘이 잠금 없이 같은 폴더에 설치 | 남김 |
| 14 | 일부 도구는 첫 설치 버전에 머묾 | 남김 |
| 15 | 확장 꾸러미 받기: 2분 제한, 이어받기 없음 | 남김 |
| 16 | 배경 갱신이 다운로드 스위치와 무관하게 받음 | 남김 |
| 17 | 점검에서 멈추는 프로그램이 설치를 30분 붙잡음 | 남김. Rust |
| 18 | 손상된 저장 목록이 언어 지원 전체를 멈춤 | 고침 |
| 19 | 문서는 Java 21, 코드는 25 | 고침 |

### 도구의 일생

| # | 문제 | 처리 |
| --- | --- | --- |
| 1 | 시작에 20초 넘게 걸리는 도구를 고장으로 취급 | 고침 |
| 2 | Zed 엔진에서 죽은 도구를 알아채지 못함 | 고침 |
| 3 | 느린 도구가 파일 작업을 막음 | 고침 |
| 4 | 돌지만 답하지 않는 도구: "없음"으로 보임, 늦게 알아챔 | 일부. 문장만 |
| 5 | Zed 엔진: 로그 없음, 말과 질문이 버려짐 | 남김. Rust |
| 6 | 도구가 시작한 프로그램이 함께 끝나지 않음 | 남김. 미확인 |
| 7 | 무거운 도구를 보거나 멈출 방법이 없음 | 남김 |
| 8 | 헬퍼의 고장이 모든 Zed 엔진 도구를 데려감 | 남김 |
| 9 | 포기한 뒤에는 스스로 다시 시도하지 않음 | 일부. 바깥 원인만 |
| 10 | 출력에 일반 글을 쓰는 프로그램을 첫 줄에서 끝냄 | 남김 |
| 11 | 도구가 도는 동안 프로젝트 폴더가 옮겨짐 | 남김 |
| 12 | 도구의 질문이 2분 뒤 사라짐 | 남김 |

### 기능

| # | 문제 | 처리 |
| --- | --- | --- |
| 1 | 이름을 입력한 뒤 실패한 이름 바꾸기가 조용함 | 고침 |
| 2 | 느린 도구가 탐색기의 파일 작업을 취소시킴 | 고침 |
| 3 | "물어볼 수 없었다"가 "없다"와 같아 보임 | 고침 |
| 4 | 라이브러리 클래스의 정의로 이동이 "없음" | 남김 |
| 5 | 글자를 칠 때마다 밑줄이 사라짐 | 남김. 미확인 |
| 6 | 빠른 수정, 서식, 도구 명령이 말없이 실패 | 고침 |
| 7 | 바쁜 도구가 요청 64개 뒤 죽은 것으로 취급됨 | 남김. 미확인 |
| 8 | 의존성으로 이동하면 도구가 하나 더 뜸 | 남김 |
| 9 | 여러 파일 이름 바꾸기가 저장 안 된 탭을 남김 | 남김 |
| 10 | 결과 목록의 내부 문장 | 일부 |
| 11 | 파일을 만들거나 지우는 편집을 조용히 거절 | 남김 |
| 12 | Zed 엔진에서 도구의 말이 버려짐 | 남김. Rust |
| 13 | 빈 Problems 목록이 도구가 멈췄다고 말하지 않음 | 남김 |
| 14 | UTF-8이 아닌 파일은 도구에 닿지 않음 | 남김 |

### Zed 엔진과 설정

| # | 문제 | 처리 |
| --- | --- | --- |
| 1 | 시작 전의 실패에 원인도 재시도도 맞는 버튼도 없음 | 고침 |
| 2 | 실패한 Node 다운로드를 다시 시도할 수 없음 | 고침 |
| 3 | Go 없는 컴퓨터에 "can't start" | 고침 |
| 4 | 읽을 수 없는 설정 파일 하나가 전체를 멈춤 | 고침 |
| 5 | 엔진의 질문과 말이 닿지 않음, 빈 로그 | 남김. Rust |
| 6 | "Apply settings"가 오늘의 기본값을 굳힘, 되돌리기 없음 | 남김 |
| 7 | 프로젝트 하나에 한 선택이 그 프로젝트를 엔진에서 뺌 | 남김 |
| 8 | 사람의 Zed 설정이 말없이 Setdown을 바꿈 | 남김 |
| 9 | 헬퍼의 죽음이 도구의 죽음처럼 보임, 계속 죽는 도구 | 일부. 세 번 한도 |
| 10 | 목록 갱신이 이 빌드가 못 읽는 확장을 받아들일 수 있음 | 남김 |
| 11 | 모든 헬퍼 요청에 30분 한도 하나, 한 번에 하나 | 남김. Rust |
| 12 | 이미 설치된 도구가 다른 프로젝트에서 네트워크를 필요로 함 | 남김. 동작은 한다. JSON은 네트워크를 먼저 시도하느라 10초가 걸린다(2절) |
| 13 | 직접 만든 연결에 환경을 줄 수 없음 | 남김 |

## 부록 B. 다시 돌리는 법

```sh
cd apps/desktop
bash .probe/lsp-faults-run.sh <이름> <상황> [<상황>…]      # 숨긴 화면, 한 번에 하나
FAULT_OFFLINE=1 bash .probe/lsp-faults-run.sh <이름> offline-rust   # 네트워크 없이
```

빌드된 앱(`dist`, `dist-electron`)을 돌리므로 고친 뒤에는 먼저 빌드한다. 결과는 `target/validation/lsp-faults-2026-11-30/<상황>/<이름>-notes.txt`(화면의 문장과 버튼), `<이름>-printed.txt`(앱의 출력)에 쌓인다. 상황 목록은 `.probe/lsp-faults.spec.ts`의 `cases`에 있다.

## 부록 C. 바뀐 곳

경로는 `apps/desktop/src/` 아래다. 테스트 파일은 각 모듈 옆의 `*.test.ts`다.

| 한 일 | 파일 |
| --- | --- |
| 실패를 원인으로 나누기(연결, 저장, 거절, 느린 시작) | `main/language/language-issue.ts`, `protocol/language.ts` |
| 찾은 프로그램 제쳐 두기, 시작 대기 시간 | `main/language/language-manager.ts`, `language-provisioner.ts`, `program-health.ts`, `server-session.ts` |
| Zed 엔진: 죽은 도구, 원인 있는 실패, 헬퍼 교체 | `main/language/project-languages.ts` |
| 프로젝트가 지정한 프로그램 | `main/language/zed-project-settings.ts` |
| 읽을 수 없는 설정 파일 (새 파일) | `main/language/unreadable-settings.ts` |
| 셸 설정을 읽지 못했다는 문장 | `main/language/server-environment.ts` |
| 파일 작업이 도구를 기다리는 시간 | `main/language/file-operations.ts` |
| 설치되지 않은 패키지와 그 명령 | `main/language/analysis-context.ts`, `core/document/analysis-context.ts` |
| 화면의 문장과 버튼 | `renderer/language/document-presentation.ts`, `DocumentAnalysisPanel.svelte` |
| 커서 자리의 말, 이름 바꾸기, 다시 보기 | `renderer/language/language-client.ts`, `renderer/adapters/monaco-editor.ts` |
| 편집기 알림 (새 파일) | `renderer/editor/monaco-notifications.ts` |
| 사이드 패널 | `renderer/language/LanguageSupport.svelte`, `ready-languages.ts` (새 파일) |
| 문서 | `docs/language-support.md` |
