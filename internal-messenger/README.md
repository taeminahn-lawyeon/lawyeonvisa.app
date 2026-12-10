# 로연 사내 메신저
독립 Node 웹 서비스. 공개 웹사이트의 빌드에 포함하거나 공개 홈에서 링크하지 않는다. Supabase는 기존 프로젝트의 분리된 스키마를 사용하고 AI API는 사용하지 않는다.

## 개발
Node 22 이상. 이 디렉터리에서 `npm ci` 및 `npm test`. 테스트는 합성 계정과 격리 DB에서 수행한다. HTTP 통합 테스트의 Google 발급자만 대체되므로 실제 Workspace 로그인 검증을 대신하지 않는다.

## 배포 게이트
- 확정 운영 Origin: `https://team.lawyeon-immigration.com` (DNS 및 HTTPS는 미설정). 기존 공개 웹사이트 Origin 및 DNS 레코드는 변경하지 않는다. 로그인 계정 도메인은 기존대로 `lawyeon.com`이다.
- 별도 HTTPS 주소와 로연 소유 Google OAuth 웹 클라이언트를 준비한다. 내부 사용자 유형을 선택할 수 있다면 내부로 제한하고 실제 HTTPS Origin만 등록한다. 서버는 Google 서명, 수신자, nonce, Workspace hosted domain, 검증된 이메일과 활성 직원 등록을 별도로 확인한다.
- `MESSENGER_ORIGIN`, `GOOGLE_CLIENT_ID`, `MESSENGER_SESSION_SECRET`(32-byte 이상 base64url), `MESSENGER_DATABASE_URL`을 서버 전용 환경에 저장한다. Supabase 변경은 먼저 격리 환경에서 두 migration을 적용하고, 런타임 연결 계정은 메신저 제한 역할만 부여한다. 기존 public 스키마의 다른 데이터 접근이 없는지 별도 확인하고 관리자 계정·service role 키를 메신저 서버에 넘기지 않는다.
- 승인 직원의 Google 고유 subject를 안전한 별도 관리 단계에서 확인하여 enable한다. 직원 이메일이나 subject 및 운영 비밀은 저장소에 올리지 않는다. 등록·채널 생성·멤버 배정은 현재 DB 관리자 단계이며 검증 전 실제 사건 데이터를 넣지 않는다.
- 팀 화면은 Relo 작성 표기만 반환한다. 실제 actor ID는 제한된 감사 확인에서만 사용한다. 브라우저에서 접근 확인을 반복하며 초기 버전에서 지속 푸시 대신 5초 재조회로 갱신한다.
- 미로그인, 비로연, 미승인 로연, 승인되었으나 미배정, 배정 후 해제, Relo 표시와 감사 기록을 실제 별도 HTTPS 테스트 주소에서 재확인하기 전에는 공개 운영 배포·병합하지 않는다.
