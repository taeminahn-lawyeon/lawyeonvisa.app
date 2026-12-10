# 로연 사내 메신저
독립 Node 웹 서비스. 공개 웹사이트 및 기존 관리자 대시보드와 별개다. 기존 Supabase의 격리 스키마를 쓰며 AI API는 사용하지 않는다.

## 개발
Node 22 이상. 이 디렉터리에서 `npm ci`와 `npm test`. 격리 DB와 합성 Google 계정으로 검증하며, 실제 Google 로그인을 대신하지 않는다.

## 배포 확인
- 운영 Origin: https://team.lawyeon-immigration.com (DNS·HTTPS 미설정). 기존 홈페이지 및 관리자 로그인을 변경하지 않는다.
- 메신저용 Google Auth Platform OAuth Web client를 만든다. 조직 밖 승인 계정도 쓸 수 있도록 External을 고르고 Authorized JavaScript origins에 운영 Origin을 등록한다. Google 데이터 접근 scope는 추가하지 않는다. 서버에 Client ID만 입력한다.
- 이미 동의한 Google 계정은 가능한 Chrome에서 One Tap/FedCM을 이용한다. 첫 동의, 계정 선택 또는 자동 선택 비지원 때는 Google 로그인 버튼만 표시한다. 이메일 코드·링크·별도 비밀번호는 사용하지 않는다. 사용자가 로그아웃한 경우 자동 재로그인을 하지 않는다.
- PREVIEW 및 배포 서버의 환경 변수는 `MESSENGER_ORIGIN`, `GOOGLE_CLIENT_ID`, `MESSENGER_SESSION_SECRET`(32-byte 이상 base64url), `MESSENGER_DATABASE_URL`. 관리자 계정·service role 키를 서버나 브라우저에 넘기지 않는다.
- 첫 두 DB migration만 분리된 검증 환경에서 먼저 적용한다. 메신저 DB 역할의 기존 public 데이터 접근이 없어야 한다. 승인 명단에 확인된 Google subject와 검증된 이메일을 미리 등록한다. 개인 Gmail도 명단에 있으면 허용한다. Google이 현재 이메일 통제를 보증하지 않는 주소는 이메일 문자열만으로 자동 등록하지 않는다.
- 미로그인, 미승인, 개인 Gmail 승인, 사건 미배정·권한 회수, 자동 로그인 재방문/로그아웃, 실제 댓글과 Relo 표시·감사 기록을 별도 HTTPS에서 확인한 뒤 운영 배포한다.
