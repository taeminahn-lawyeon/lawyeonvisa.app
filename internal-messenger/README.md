# 로연 사내 메신저
독립 Node 웹 서비스. 공개 웹사이트의 빌드에 포함하거나 공개 홈에서 링크하지 않는다. Supabase는 기존 프로젝트의 분리된 스키마를 사용하고 AI API는 사용하지 않는다.

## 개발
Node 22 이상. 이 디렉터리에서 `npm ci` 및 `npm test`. 테스트는 합성 계정과 격리 DB에서 수행한다. HTTP 통합 테스트의 Google 발급자만 대체되므로 실제 Workspace 로그인 검증을 대신하지 않는다.

## 배포 게이트
- 운영 주소: https://team.lawyeon-immigration.com (DNS·HTTPS는 아직 설정하지 않았다). 공개 웹사이트와 기존 관리자 로그인은 변경하지 않는다.
- 로그인은 승인된 @lawyeon.com 계정의 Supabase 이메일 OTP로 처리한다. Google OAuth 연동, 비밀번호, GPT/Gemini 연동을 사용하지 않는다.
- 메신저 전용 서버 환경 변수: `MESSENGER_ORIGIN`, `MESSENGER_SESSION_SECRET` (32-byte 이상 base64url), `MESSENGER_DATABASE_URL`, `MESSENGER_SUPABASE_URL`, `MESSENGER_SUPABASE_PUBLISHABLE_KEY`. 관리자 계정, 서비스 역할 키 및 운영 비밀은 클라이언트와 저장소에 넣지 않는다.
- 격리 환경에서 db/001~003을 검증한다. 제한 DB 역할로 기존 public 데이터에 접근할 수 없는지 확인한다. 승인 직원은 Supabase Auth에 사전 생성하고, 메신저 staff의 email 및 google_subject(레거시 열 이름, 이메일 방식에선 일치하는 Supabase Auth UUID)에 따로 등록한다. 일반 사용자는 공개 가입할 수 없다. 채널과 멤버 배정은 메신저 전용 데이터다.
- 실제 로연 이메일 수신 테스트 전 현 프로젝트의 메일 전송 및 템플릿 설정을 읽기 확인한다. Supabase 기본 SMTP는 조직 팀 외 주소에 보낼 수 없으며, 프로젝트 템플릿은 메신저용으로 독립적으로 적용되는 설정이 아니다. 기존 사이트·관리자 흐름에 영향이 생길 수 있는 공용 템플릿, SMTP, 링크 리디렉션 변경은 승인 없이 하지 않는다. 메신저 템플릿에는 수신자가 입력할 수 있는 OTP가 표시돼야 한다. 격리 전송 경로가 필요한 경우 먼저 합성 데이터로 시험한다.
- 배포 전 미로그인, 미승인, 미배정, 권한 회수, 스레드 답글, Relo 표시와 감사 기록을 별도 HTTPS 주소에서 검증한다. 합성 테스트의 메일 전송 대체 구현은 실제 발송 검증을 대신하지 않는다.
