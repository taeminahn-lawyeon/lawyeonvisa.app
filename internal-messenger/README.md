# 로연 팀 메신저

운영 화면은 [팀 메신저](https://www.lawyeon-immigration.com/team/)에서 연다. GitHub Pages가 `team/`의 HTML, CSS와 JavaScript를 제공하고, 같은 홈페이지에서 사용하는 Supabase 프로젝트의 전용 Edge Function과 비공개 스키마가 인증 및 대화를 처리한다.

## 운영 코드

- `../team/` — 브라우저 화면과 Google 로그인, 채널·DM, 메시지·스레드, 멘션과 반응
- `edge/` — 운영 Edge Function과 [배포 및 작성자 권한 안내](edge/README.md)
- `db/` — 운영 메신저의 데이터 구조와 권한 변경 이력

공개 저장소에는 승인 명단과 사건 자료를 저장하지 않는다. 최초 승인 후에는 센터장 계정에서 팀원을 관리한다. 사건 채널을 만들 때 대화에 참여할 사람을 선택하고, 채널 정보에서 진행 상태와 후속 업무를 공유한다.

## 로컬 프로토타입

`server.mjs`와 이 디렉터리 바로 아래의 정적 파일은 기존 독립 Node 서버의 개발용 프로토타입이다. 해당 서버의 테스트는 Node 22 이상에서 이 디렉터리의 `npm ci`, `npm test`로 실행한다. 운영 화면과 API 변경은 위의 운영 코드 경로에 반영한다.
