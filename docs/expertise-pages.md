# 업무분야 페이지

업무분야 목록은 한국어 홈 `/ko/#expertise`와 영어 홈 `/#expertise`에 둔다. 각 세부 업무는 분야별 상세 페이지의 해당 항목으로 연결한다.

## 분류 기준

| 분야 | 세부 업무 |
| --- | --- |
| 사범심사·입국규제 | 출입국 조사·사범심사 / 출국명령·강제퇴거·보호 / 입국규제 해제·사증발급 거부 / 행정심판·행정소송 |
| 국적·국제이주 | 국적 취득·회복·상실 / 복수국적·국적선택·이탈 / 국적판정·가족관계등록 / 재외동포의 귀국·자산이전 / 외국인투자·투자이민 |
| 기업이민 | 출입국관리법 위반 조사·제재 / 해외 임직원의 출장·파견 / 외국인 채용·취업활동 |
| 이민법 자문 | 국내 장기체류·영주 / 사업·창업과 체류자격 / 해외소득·원격근무자의 국내 체류 |

입국규제 해제와 사증발급 거부는 하나의 세부 업무로 안내한다. 출입국 처분에 대한 불복은 사범심사·입국규제에, 고용 기업의 조사·제재는 기업이민에 둔다. 인사이트·최근 업무사례의 주제 분류는 별도로 관리한다.

기존 국문·영문 분야 주소를 계속 사용한다. 종전 행정 분야의 기본 주소와 행정심판 링크는 사범심사·입국규제의 행정심판·행정소송 항목으로 연결한다. 반환 청구, 가족 초청, 대학·교육기관의 기존 세부 주소는 해당 설명을 열 수 있도록 유지한다.

## 편집과 빌드

- 문안: 홈 목록은 `content/home.{ko,en}.html`, 분야별 상세 설명은 `content/expertise-*.{ko,en}.html`에서 수정한다.
- 등록부·메타데이터: `scripts/build-site.js`의 `PAGES` 배열.
- 페이지 전용 스타일: `css/expertise.css`. 공통 색상·글꼴은 `css/site.css`를 사용한다.
- 이전 목록 주소는 빌드 시 홈으로 연결되며 사이트맵에는 포함하지 않는다.
- 배포 산출물은 `node scripts/build-site.js`로 생성한다. 생성된 루트·`ko` HTML은 직접 편집하지 않는다.
- 배포 전 `npm run validate`, `npm run validate:biz-i18n`, 새 페이지의 내부 링크·언어 전환·앵커를 확인한다.

소개 페이지는 정적 콘텐츠이며 접수 데이터베이스나 신청서 동작을 변경하지 않는다.

## 2026-12-18 상세 설명 검토 기록

- 사범심사에서 교통사고 사건의 불송치 결정서를 제출한 경위와 심사 결과는 [센터가 공개한 업무사례](/ko/f6-immigration-review-no-departure-order-case-2026)를 따른다. 당시 심사기준과 해당 사건의 결과를 다른 사건에 일반화하지 않는다.
- 사증 거부와 입국금지결정의 구별은 [대법원 2017두38874](https://www.law.go.kr/precInfoP.do?precSeq=208725), 파견 근로자에 대한 사용사업주의 고용 여부는 [대법원 2018도3690](https://www.law.go.kr/LSW/precInfoP.do?precSeq=211623)의 사실관계와 판시 범위에 한정했다.
- [출입국관리법](https://www.law.go.kr/법령/출입국관리법) 제60조·제65조의 절차를 구분했다. [국적법](https://www.law.go.kr/법령/국적법) 제9조·제10조의 국적회복과 외국국적 포기 의무, 제14조부터 제15조까지의 국적이탈과 상실 시점을 구분했다.
- 귀국 시 부동산 신고는 [부동산 거래신고 등에 관한 법률 제8조](https://www.law.go.kr/LSW/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1033340101), 투자 유형별 체류자격은 [법무부 공익사업 투자이민 안내](https://www.immigration.go.kr/immigration/1523/subview.do)를 참고했다.
- 출장·파견과 원격근무는 [단기취업 안내](https://www.mofa.go.kr/my-en/brd/m_26576/view.do?page=2&seq=5)와 [디지털노마드 안내](https://overseas.mofa.go.kr/us-newyork-ko/brd/m_4217/view.do?seq=1072083)를 참고했다. 공관별 제출서류나 변동되는 연도별 소득 기준은 싣지 않았다.

## 2026-12-18 업무 소개 최종 반영

국·영문 네 분야와 15개 세부 업무에는 체류자격의 명칭을 쓰고 코드는 생략한다. 분야 페이지의 관련 글 링크 문구에도 같은 기준을 적용했다. 글 원문과 발행 제목, 주소는 유지한다. 종전 `expertise-criminal#stay`는 주요 업무 제목으로 연결한다. 사례와 판례 해설은 개별 글에서 다룬다.

[콘텐츠 품질](https://developers.google.com/search/docs/fundamentals/creating-helpful-content), [SEO 기본 가이드](https://developers.google.com/search/docs/fundamentals/seo-starter-guide), [생성형 AI 검색](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) 및 [AI 기능](https://developers.google.com/search/docs/appearance/ai-features)의 본문·링크 설명 지침을 참고했다. 코드 생략은 센터의 편집 방침이다. [커뮤니티 질문](https://support.google.com/webmasters/thread/479165369/how-should-i-structure-service-pages-on-a-small-business-website-to-improve-local-visibility?hl=en)은 답변을 확인하지 못해 반영하지 않았다.
