#!/usr/bin/env node
/* ============================================================
   build-site.js — assembles per-language static pages from
   shared partials (head/header/footer) + per-language content.

   Output: English at repo root (e.g. main.html), Korean under /ko
   (e.g. ko/main.html). Run:  node scripts/build-site.js
   ============================================================ */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const SITE = 'https://www.lawyeon-immigration.com';
// 기사 하단 고지문에 도메인이 글자로 적혀 있다. 도메인을 바꿀 때 그 45곳을
// 따로 찾아 고치면 반드시 빠뜨리는 곳이 생기므로, 본문에는 __DOMAIN__ 토큰만
// 두고 여기서 만들어 넣는다. 바꿀 곳은 위의 SITE 한 줄뿐이다.
const DOMAIN = SITE.replace(/^https?:\/\//, '').replace(/^www\./, '');
const LANGS = ['en', 'ko'];
// 검색엔진 소유 확인 태그. 홈(/, /ko/)에만 넣는다. 네이버 서치어드바이저는 등록한
// 홈페이지 주소의 <head> 에서 이 태그를 찾는다. 값은 공개되어도 무방하다.
const SITE_VERIFICATION_TAGS = [
  '<meta name="naver-site-verification" content="e17e3ba4eede3bf088de6727cb2dfeac1fb53b39">',
];

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const replaceAll = (s, find, val) => s.split(find).join(val == null ? '' : val);
// Version assets by content, including the two files used only on the home pages.
const assetUrl = (file) => '/' + file + '?v=' + crypto.createHash('sha256')
  .update(read(file)).digest('hex').slice(0, 12);
const SITE_CSS_URL = assetUrl('css/site.css');
const HOME_CSS = `<link rel="stylesheet" href="${assetUrl('css/home-lists.css')}">`;
const HOME_SCRIPT = `<script src="${assetUrl('js/home-lists.js')}"></script>`;

// ---- shared partials ----
const HEAD = read('partials/head.html');
const HEADER = read('partials/header.html');
const FOOTER = { en: read('partials/footer.en.html'), ko: read('partials/footer.ko.html'), vi: read('partials/footer.vi.html') };
// Scripts every built page gets. site.js is presentation-only (site navigation,
// article CTAs, share button) — it no longer touches auth.
const SCRIPTS = `<script src="${assetUrl('js/site.js')}"></script>`;
function fontPreloads(lang) {
  const fonts = ['eb-garamond', 'source-sans-3'];
  if (lang === 'ko') fonts.push('suit');
  return fonts.map(name => `<link rel="preload" href="/css/fonts/${name}.woff2" as="font" type="font/woff2" crossorigin>`).join('\n');
}

// Supabase is loaded only by the pages that actually submit a form
// (pre-consultation, visit booking, corporate advisory). Article and index
// pages used to pull it in just for the header login button; that button is
// gone, so ~40 pages no longer download 60+ KB of client they never used.
// Opt in per page with `supabase: true` in PAGES.
const SUPABASE_SCRIPTS = [
  '<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>',
  '<script src="__BASE__js/supabase-client.js?v=20260911"></script>',
].join('\n');

// 사이트 이름은 언어와 무관하게 하나로 고정한다.
// Google 은 도메인 단위로 사이트 이름을 하나만 고르며, 페이지마다 다른 이름을
// 선언하면(이전에는 언어별로 4가지였다) 판단을 포기하고 도메인(lawyeon-immigration.com)을
// 그대로 표시한다. og:site_name·WebSite.name·index.html 이 모두 같아야 한다.
const SITE_NAME = 'Law Firm Lawyeon Immigration Law Center';
// 대체 이름. Google 은 대표 이름을 채택하지 못하면 여기서 고르고, 그것도 없으면
// 도메인을 표시한다. 하위 페이지 제목은 '— Law Firm Lawyeon'·'— 법무법인 로연'
// 으로 끝나므로 그 짧은 이름도 후보에 넣어 사이트 전체의 표기가 후보 안에 들게 한다.
const SITE_NAME_ALT = ['법무법인 로연 출입국이민법센터', 'Law Firm Lawyeon', '법무법인 로연'];

// ---- per-language UI strings (header chrome) ----
const STRINGS = {
  en: { brandName: 'Law Firm Lawyeon', brandSub: 'Immigration Law Center',
        siteName: SITE_NAME, siteNameAlt: SITE_NAME_ALT,
        navExpertise: 'Expertise', navInsights: 'Insights', navCaseStudies: 'Recent Case', navCases: 'Newsletters & News', navConsult: 'Contact',
        navLabel: 'Main navigation' },
  ko: { brandName: '법무법인 로연', brandSub: '출입국이민법센터',
        siteName: SITE_NAME, siteNameAlt: SITE_NAME_ALT,
        navExpertise: '업무분야', navInsights: '인사이트', navCaseStudies: '최근 업무사례', navCases: '뉴스레터·소식', navConsult: '문의',
        navLabel: '주요 메뉴' },
  vi: { brandName: 'Law Firm Lawyeon', brandSub: 'Trung tâm Xuất nhập cảnh & Di trú',
        siteName: SITE_NAME, siteNameAlt: SITE_NAME_ALT,
        navExpertise: 'Lĩnh vực hoạt động', navInsights: 'Thông tin pháp lý', navCaseStudies: 'Vụ việc', navCases: 'Bản tin & Tin tức', navConsult: 'Liên hệ',
        navLabel: 'Điều hướng chính' },
};

// Directory prefix each language's built pages live under (en at root).
const LANG_DIR = { en: '', ko: 'ko/', vi: 'vi/' };
// Root-absolute nav home per language, so shared header links resolve correctly
// from any depth (vi pages reuse the English top-level pages).
const NAV_HOME = { en: '', ko: '/ko/', vi: '/' };
// 각 언어의 홈 URL. 홈은 /main 이 아니라 도메인 루트다 — Google 은 사이트 이름을
// 루트에서만 읽고, /main 과 / 가 함께 있으면 홈페이지가 둘로 갈린다.
const HOME_URL = { en: '/', ko: '/ko/', vi: '/' };
// 페이지의 사이트 경로. 홈이면 '' (루트), 그 외에는 id.
const pagePath = (page, lang) => (page.home ? '' : page.id);
const pageUrl = (page, lang) => `${SITE}/${LANG_DIR[lang]}${pagePath(page, lang)}`;

// 빌드 시스템 밖에 있으나 색인 대상인 정적 문서.
const STATIC_PAGES = ['terms-of-service', 'privacy-policy', 'refund-policy'];

// Keep old bookmarks working on GitHub Pages without publishing duplicate lists.
// The existing homepage reserves #cases for the newsletters / firm news strip.
const HOME_SECTIONS = {
  expertise: 'expertise', insights: 'insights', cases: 'case-studies',
  newsletters: 'cases', news: 'cases',
};

function writeListRedirects() {
  for (const lang of LANGS) {
    const home = HOME_URL[lang];
    for (const [slug, anchor] of Object.entries(HOME_SECTIONS)) {
      const target = home + '#' + anchor;
      const label = lang === 'ko' ? '홈페이지로 이동' : 'Continue to the home page';
      const redirect = slug === 'insights'
        ? `const cat = new URLSearchParams(location.search).get('cat');
location.replace('${home}' + (cat ? '?cat=' + encodeURIComponent(cat) : '') + '#insights');`
        : `location.replace('${target}');`;
      const html = `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="UTF-8">
<link rel="canonical" href="${SITE}${home}">
<meta http-equiv="refresh" content="0; url=${target}">
<title>${STRINGS[lang].siteName}</title>
</head>
<body>
<a href="${target}">${label}</a>
<script>${redirect}</script>
</body>
</html>
`;
      fs.writeFileSync(path.join(ROOT, LANG_DIR[lang], slug + '.html'), html, 'utf8');
    }
  }
}

// ---- page registry (add pages here as they are migrated) ----
const PAGES = [
  {
    "id": "g1-visa-refusal-after-departure-order-cancellation-korea",
    "content": "g1-visa-refusal-after-departure-order-cancellation-korea",
    "langs": [
      "ko",
      "en"
    ],
    "section": "newsletters",
    "modified": "2026-12-19",
    "title": {
      "ko": "출국명령 취소 후 G-1 체류불허의 위법성",
      "en": "Refusal of a change to G-1 status after a departure order was set aside"
    },
    "desc": {
      "ko": "출국명령 취소판결의 기속력에 관한 주장을 배척하고도 법원이 같은 취업 이력을 이유로 한 체류자격 변경 불허를 취소한 이유를 살펴봅니다.",
      "en": "Why a court set aside a refusal to change to G-1 status even though it found that the earlier ruling on the departure order did not bind the immigration authority on that question."
    }
  },
  {
    "id": "foreigner-drug-use-allegation-non-prosecution-korea",
    "content": "foreigner-drug-use-allegation-non-prosecution-korea",
    "langs": [
      "ko",
      "en"
    ],
    "section": "cases",
    "modified": "2026-12-19",
    "title": {
      "ko": "외국인 마약 전달 사건의 투약 혐의 불기소",
      "en": "Non-prosecution of a drug-use allegation in a foreign national’s drug delivery case"
    },
    "desc": {
      "ko": "마약 전달 사건에서 투약 혐의도 함께 조사받은 의뢰인을 변호했습니다. 투약 혐의에 대해서는 불기소 처분이 내려졌고 전달 혐의는 공판에서 다뤄졌습니다.",
      "en": "Lawyeon represented a client investigated for both drug delivery and drug use. The prosecution declined to charge the client with drug use. The delivery charge went to trial."
    }
  },
  {
    "id": "f4-visa-dui-departure-order-humanitarian-korea",
    "content": "f4-visa-dui-departure-order-humanitarian-korea",
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "F-4 재외동포의 음주운전 출국명령과 인도적 사유",
      "en": "DUI departure orders and humanitarian grounds for F-4 visa holders"
    },
    "desc": {
      "ko": "음주운전으로 출국명령을 받은 두 사건에서 가족의 국내 생활기반과 재범 우려에 관한 판단이 어떻게 달랐는지 재결 이유를 살펴봅니다.",
      "en": "Two Korean immigration appeals after drink-driving convictions show how the evidence of family life in Korea and the risk of further offences affected each decision."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "f6-visa-extension-separation-before-divorce-judgment",
    "content": "f6-visa-extension-separation-before-divorce-judgment",
    "langs": [
      "ko",
      "en"
    ],
    "section": "newsletters",
    "modified": "2026-12-19",
    "title": {
      "ko": "이혼 확정 전 혼인단절과 F-6 비자 연장",
      "en": "F-6 visa extension for marital breakdown before divorce"
    },
    "desc": {
      "ko": "장기간 별거 중인 외국인에게 이혼 확정 전 F-6-3 체류요건을 인정한 판결입니다. 혼인파탄의 주된 책임과 체류연장 불허 취소소송에서 이를 입증하는 방법을 분석합니다.",
      "en": "A court recognized F-6-3 eligibility before divorce. The decision examines primary responsibility for marital breakdown and the evidence supporting a challenge to an extension refusal."
    }
  },
  {
    "id": "e74-e74r-combined-employment-quota-2026",
    "content": "e74-e74r-combined-employment-quota-2026",
    "langs": [
      "ko",
      "en"
    ],
    "section": "newsletters",
    "modified": "2026-12-19",
    "title": {
      "ko": "E-7-4·E-7-4R 고용한도 예외와 추가 추천",
      "en": "Exceptions to E-7-4 and E-7-4R employment limits"
    },
    "desc": {
      "ko": "E-7-4와 E-7-4R을 함께 고용하는 기업도 일반 기준이 더 유리하면 지역특화형 상한을 넘는 추천이 가능합니다. 국민 고용인원과 기존 근로자의 자격 변경에 따른 한도 계산을 설명합니다.",
      "en": "Employers with both E-7-4 and E-7-4R workers may use the more favorable general limit. The analysis shows when this permits additional recommendations and how status changes affect capacity."
    }
  },
  {
    "id": "f6-marriage-visa-requirements-status-change-korea",
    "content": "f6-marriage-visa-requirements-status-change-korea",
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "출산 전후의 결혼이민 비자 신청과 국내 체류",
      "en": "Applying for an F-6 marriage visa and staying in Korea before and after childbirth"
    },
    "desc": {
      "ko": "자녀 출생신고 전에 체류기간이 끝나는 부부가 결혼이민 자격으로 변경하려는 경우, 요건별 면제 시기와 그 사이 국내 체류 방법을 살펴봅니다.",
      "en": "For couples whose current stay expires before the birth can be registered, the timing of F-6 exemptions matters when planning how to remain in Korea."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "foreigner-pension-refund-overseas-case-2026",
    "section": "cases",
    "content": "foreigner-pension-refund-overseas-case-2026",
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "소멸시효를 앞둔 해외 거주 외국인의 국민연금 반환일시금 지급",
      "en": "Korean National Pension refund claimed from abroad before the deadline"
    },
    "desc": {
      "ko": "국민연금 반환일시금 청구 시효가 약 3개월 남은 상황에서 해외 계좌 증빙을 공단과 협의하고 호주에서 인증한 원본을 받아 청구한 사례입니다.",
      "en": "With about three months left to claim a Korean National Pension refund, Lawyeon discussed bank records with the NPS and filed the originals sent from Australia."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "f6-immigration-review-no-departure-order-case-2026",
    "section": "cases",
    "content": "f6-immigration-review-no-departure-order-case-2026",
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "벌금 400만 원을 받은 결혼이민자의 출국명령 없는 사범심사 종결",
      "en": "Continued F-6 residence without a departure order after a KRW 4 million fine"
    },
    "desc": {
      "ko": "사범심사 과정에서 이미 종결된 교통사고가 수사 중인 것으로 조회되어 불송치 결정서를 제출했습니다. 의뢰인이 출국할 경우 자녀 양육에 공백이 생기는 사정도 소명했습니다.",
      "en": "During an immigration review, Lawyeon filed the decision closing a separate case still listed as pending and explained the effect of the client’s departure on childcare."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "expertise-criminal",
    "content": "expertise-criminal",
    "expertise": true,
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "사범심사·입국규제 — 법무법인 로연",
      "en": "Immigration Enforcement — Law Firm Lawyeon"
    },
    "desc": {
      "ko": "출입국 조사와 사범심사, 출국명령·강제퇴거명령에 대한 불복 절차를 대리합니다. 출국하신 분의 위임을 받아 입국규제를 조회하고 해제 요청과 사증발급 신청을 진행합니다.",
      "en": "We represent clients in immigration investigations and reviews, challenges to departure and deportation orders, applications to lift entry bans and visa applications."
    }
  },
  {
    "id": "expertise-corporate",
    "content": "expertise-corporate",
    "expertise": true,
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "기업이민 — 법무법인 로연",
      "en": "Corporate Immigration — Law Firm Lawyeon"
    },
    "desc": {
      "ko": "외국인 채용과 해외 임직원의 출장·파견에 필요한 사증 및 체류허가 신청을 대리합니다. 외국인 고용에 따른 출입국관리법 위반 조사와 제재에 대응합니다.",
      "en": "We advise companies on hiring foreign employees and assigning staff to Korea. We handle visa applications, immigration investigations and challenges to sanctions."
    }
  },
  {
    "id": "expertise-visa",
    "content": "expertise-visa",
    "expertise": true,
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "이민법 자문 — 법무법인 로연",
      "en": "Immigration Advisory — Law Firm Lawyeon"
    },
    "desc": {
      "ko": "국내 장기체류와 영주, 사업체 인수 및 창업, 해외소득과 원격근무에 관하여 서면으로 자문합니다. 신청 가능한 체류자격별 장단점과 향후 체류에 미치는 영향을 검토합니다.",
      "en": "We provide written advice on long-term and permanent residence, starting or acquiring a business, overseas income and remote work in Korea."
    }
  },
  {
    "id": "expertise-residence",
    "content": "expertise-residence",
    "expertise": true,
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "국적·국제이주 — 법무법인 로연",
      "en": "Nationality & International Relocation — Law Firm Lawyeon"
    },
    "desc": {
      "ko": "대한민국 국적의 취득과 상실, 국적선택과 이탈, 국적판정 및 가족관계등록 업무를 맡고 있습니다. 귀국과 국내 이주에 따른 자산이전과 외국인투자에 관하여 자문합니다.",
      "en": "We advise on Korean nationality, naturalization, reinstatement, renunciation and family registration, as well as asset transfers and investment when moving to Korea."
    }
  },
  {
    "id": "expertise-admin",
    "legacy": true,
    "content": "expertise-admin",
    "expertise": true,
    "langs": [
      "ko",
      "en"
    ],
    "modified": "2026-09-17",
    "title": {
      "ko": "출입국 처분 불복과 반환 청구 — 법무법인 로연",
      "en": "Immigration Appeals and Refund Claims — Law Firm Lawyeon"
    },
    "desc": {
      "ko": "출입국 처분에 대한 행정심판·행정소송과 국민연금·투자예치금 등 반환 청구를 대리합니다.",
      "en": "Administrative appeals and immigration litigation, National Pension lump-sum refunds and investment deposit repayment claims."
    }
  },
  {
    id: 'main', content: 'home', jsonld: true, home: true,
    // 홈페이지 title 은 사이트 이름과 정확히 같아야 한다. Google 은 사이트 이름을
    // 고를 때 WebSite.name·og:site_name 과 함께 홈의 <title> 도 후보로 읽는데,
    // 서로 다르면 판단이 흔들린다.
    title: { en: SITE_NAME,
             ko: '법무법인 로연 출입국이민법센터' },
    desc:  { en: 'Law Firm Lawyeon Immigration Law Center. Legal representation for criminal cases, contracts and immigration office affairs for expats and migrants in Korea.',
             ko: '법무법인 로연 출입국이민법센터. 외국인·이주민을 위한 형사사건, 계약, 출입국 민원 등 법률 대리 서비스.' },
  },
  {
    id: 'consultation', content: 'consultation', supabase: true,
    title: { en: 'Online Inquiry — Law Firm Lawyeon', ko: '온라인 문의 — 법무법인 로연' },
    desc:  { en: 'Contact Law Firm Lawyeon. Send us your visa, immigration or criminal matter and we will review it and reply by email.',
             ko: '법무법인 로연 온라인 문의. 비자·출입국·형사 사안을 남겨 주시면 검토 후 이메일로 회신드립니다.' },
  },
  {
    id: 'booking', content: 'booking', supabase: true,
    title: { en: 'Book a Visit Consultation — Law Firm Lawyeon', ko: '방문 상담 예약 — 법무법인 로연' },
    desc:  { en: 'Book an in-person consultation at the Seoul or Gwangju office of Law Firm Lawyeon. Weekdays 10:00–17:00, 1-hour slots.',
             ko: '법무법인 로연 서울·광주 사무소 방문 상담 예약. 평일 10:00–17:00, 1시간 단위(점심 12:00–13:00 제외).' },
  },
  {
    id: 'price-list', content: 'price-list',
    title: { en: 'Fees — Law Firm Lawyeon', ko: '보수 기준 — 법무법인 로연' },
    desc:  { en: 'Reference fees for immigration matters handled by Law Firm Lawyeon. The fee for every matter is proposed after a pre-consultation and a review of the procedure involved.',
             ko: '법무법인 로연 출입국 업무 보수 기준. 모든 업무에 관한 비용은 사전 상담 후 업무 절차를 검토하여 제안을 드립니다.' },
  },
  {
    id: 'corporate-advisory', content: 'corporate-advisory', supabase: true,
    title: { en: 'Corporate Advisory Inquiry — Law Firm Lawyeon', ko: '기업 자문 문의 — 법무법인 로연' },
    desc:  { en: 'Corporate advisory for foreign-employee visas, immigration compliance and employment matters. Send an inquiry — no sign-up required.',
             ko: '외국인 임직원 비자·출입국 규정 준수·고용 사안에 대한 기업 자문. 회원가입 없이 문의를 남겨 주세요.' },
  },
  {
    "id": "korea-business-immigration-visa-guide-d9-4-d9-5-2026",
    "content": "article",
    "title": {
      "ko": "외국인 개인사업자의 D-9-4·D-9-5 비자",
      "en": "D-9-4 and D-9-5 visas for foreign business owners in Korea"
    },
    "desc": {
      "ko": "외국인이 본인 명의의 개인사업자로 한국에서 매장을 운영할 때 적용되는 D-9-4·D-9-5 요건을 설명합니다. 법인 창업과 개인사업의 차이, 학력에 따른 투자금 기준을 다룹니다.",
      "en": "D-9-4 and D-9-5 requirements for foreign nationals operating a sole proprietorship in Korea, including how business form and education affect the visa and investment requirements."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "foreigner-franchise-business-korea-2026",
    "content": "foreigner-franchise-business-korea-2026",
    "title": {
      "ko": "D-9-4·D-9-5 비자의 투자금 인정 요건",
      "en": "Investment fund requirements for D-9-4 and D-9-5 visas"
    },
    "desc": {
      "ko": "부모가 보낸 돈과 국내에서 모은 자금을 합쳐 사업을 시작할 때 각각 얼마를 투자금으로 인정받을 수 있는지, 송금 경위와 지출 증빙을 살펴봅니다.",
      "en": "When a business owner combines family transfers and savings in Korea, how much counts toward the D-9 investment requirement? The evidence depends on the source and use of the funds."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "how-to-open-a-business-in-korea-as-a-foreigner-2026",
    "content": "how-to-open-a-business-in-korea-as-a-foreigner-2026",
    "title": {
      "ko": "외국인의 한국 창업과 D-9 비자 신청 절차",
      "en": "Starting a business in Korea and applying for a D-9 visa"
    },
    "desc": {
      "ko": "가맹 승인과 사증 발급 전에 점포 임대차계약을 요구받은 경우를 들어, 계약과 인허가 및 사증 신청의 순서와 지출에 따른 위험을 살펴봅니다.",
      "en": "A prospective franchisee is asked to sign a lease before the franchise and visa are approved. What happens to the deposit and other costs if either falls through?"
    },
    "modified": "2026-12-19"
  },
  {
    "id": "korea-permanent-residency-foreign-business-owner-2026",
    "content": "korea-permanent-residency-foreign-business-owner-2026",
    "title": {
      "ko": "D-9 사업자의 체류기간 연장과 F-2-99 변경",
      "en": "D-9 extensions and changes to F-2-99 residence status"
    },
    "desc": {
      "ko": "개인사업자의 영업 실적에 따른 체류기간 연장과 거주자격 변경을 구분하고, 체류기간 산정과 소득을 증명할 수 있는 시점이 신청에 미치는 영향을 살펴봅니다.",
      "en": "Extending D-9 status and changing to F-2-99 involve different tests. The qualifying period and the availability of tax records can affect when to apply."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "chosun-university-student-legal-mou-2026",
    "content": "chosun-university-student-legal-mou-2026",
    "section": "news",
    "title": {
      "ko": "조선대학교와 외국인 유학생 법률지원 협약 체결",
      "en": "Legal support agreement with Chosun University for international students"
    },
    "desc": {
      "ko": "법무법인 로연이 조선대학교 대외협력처와 외국인 유학생 법률지원 업무협약을 체결했습니다. 조선대학교 유학생을 대상으로 출입국관리법과 졸업 후 비자를 주제로 한국 법령 특강을 진행했습니다.",
      "en": "Lawyeon signed an agreement with Chosun University to support international students and delivered a lecture on Korean immigration law and visa options after graduation."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "d10-job-seeker-visa-korea-2026",
    "content": "d10-job-seeker-visa-korea-2026",
    "title": {
      "ko": "D-10 구직 비자 신청 요건과 활동 범위",
      "en": "D-10 job seeker visa requirements and permitted activities"
    },
    "desc": {
      "ko": "구직 자격으로 변경한 뒤 인턴이나 시간제 취업이 가능한지, 국내 대학 졸업자와 전문직 근무 후 구직하는 사람의 활동 범위를 비교합니다.",
      "en": "Can you work as an intern or take a part-time job in Korea on D-10 status? The rules differ for recent graduates of Korean universities and former professional workers."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "d10-visa-points-system-deduction-korea-2026",
    "content": "d10-visa-points-system-deduction-korea-2026",
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "D-10-1 구직 비자 점수제와 감점 기준",
      "en": "D-10-1 job seeker visa points and deductions"
    },
    "desc": {
      "ko": "D-10-1 점수제에서 벌금·범칙금은 감점이나 결격사유가 될 수 있습니다. 처벌 이력의 적용기간과 한국어 성적 등 증빙의 유효기간이 신청일의 점수에 미치는 영향을 설명합니다.",
      "en": "Criminal fines and immigration penalties can reduce a D-10-1 score or bar an application. Deduction periods and evidence expiry dates affect the score available when applying."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "d10-2-startup-preparation-visa-korea-2026",
    "content": "d10-2-startup-preparation-visa-korea-2026",
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "D-10-2 기술창업준비 비자와 D-8-4 변경 요건",
      "en": "D-10-2 start-up preparation and D-8-4 visa requirements"
    },
    "desc": {
      "ko": "D-10-2는 특허 출원·등록과 OASIS 이수 등 신청 근거에 따라 준비할 수 있는 체류기간이 달라집니다. 그 기간에 D-8-4 변경의 필수항목과 점수를 갖추는 계획을 설명합니다.",
      "en": "D-10-2 stay periods depend on qualifying grounds such as patent registration or OASIS training. Preparation must also allow time to meet the mandatory items and points for D-8-4."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "foreigner-criminal-fine-deportation-reentry-ban-korea-2026",
    "content": "foreigner-criminal-fine-deportation-reentry-ban-korea-2026",
    "modified": "2026-12-19",
    "modifiedKo": "2026-12-19",
    "title": {
      "ko": "외국인 형사판결 확정 후 사범심사와 출국조치·입국규제 대응",
      "en": "Immigration review and removal after a final criminal judgment in Korea"
    },
    "desc": {
      "ko": "두 차례 벌금형을 받으신 경우 각각의 벌금액과 형이 확정된 날을 확인하는 이유를 설명하고, 음주운전으로 벌금 500만 원을 선고받은 외국인에 대한 출국명령이 취소된 사례를 소개합니다.",
      "en": "How two fines can affect an immigration review in Korea and why a departure order was set aside in a case involving a KRW 5 million fine for driving under the influence."
    }
  },
  {
    "id": "foreigner-immigration-penalty-fine-deportation-korea-2026",
    "content": "foreigner-immigration-penalty-fine-deportation-korea-2026",
    "modified": "2026-12-19",
    "title": {
      "ko": "외국인 출입국 범칙금 처분과 체류 제한 기준",
      "en": "Immigration penalty notices and residence restrictions in Korea"
    },
    "desc": {
      "ko": "범칙금 300만 원과 별건 벌금 200만 원을 받은 경우를 예로 들어 구직 자격 변경의 제한과 감점을 구분하고, 범칙금 납부기한과 출국기한을 살펴봅니다.",
      "en": "How an immigration penalty and a criminal fine can affect a change of status in Korea, and what to check in the record of the violation."
    }
  },
  {
    "id": "foreigner-unlawful-stay-voluntary-departure-korea-2026",
    "content": "foreigner-unlawful-stay-voluntary-departure-korea-2026",
    "title": {
      "ko": "불법체류 자진출국과 단속 적발에 따른 처분",
      "en": "Voluntary departure and immigration enforcement after an overstay in Korea"
    },
    "desc": {
      "ko": "자진출국과 단속 적발에 따른 처분의 차이, 한시적으로 시행된 범칙금·입국금지 감면의 범위와 출국 전에 확인할 국내 체류 절차를 살펴봅니다.",
      "en": "Voluntary departure after an overstay in Korea, the limits of past amnesty programs and which options for lawful stay to check before reporting departure."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "foreigner-immigration-detention-temporary-release-korea-2026",
    "content": "foreigner-immigration-detention-temporary-release-korea-2026",
    "title": {
      "ko": "외국인 보호조치와 보호일시해제 신청",
      "en": "Immigration detention and temporary release in Korea"
    },
    "desc": {
      "ko": "보호 중인 가족을 위해 일시해제를 신청하는 절차와 치료 필요성, 거주지 등 심사사항을 설명합니다. 강제퇴거명령에 대한 불복기한은 별도로 확인해야 합니다.",
      "en": "How to apply for temporary release from immigration detention in Korea, document the need for treatment and keep track of the separate deadline for a deportation challenge."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "visa-extension-change-denial-reapply-appeal-korea-2026",
    "content": "visa-extension-change-denial-reapply-appeal-korea-2026",
    "title": {
      "ko": "체류기간 연장·자격 변경 불허 후 재신청과 불복",
      "en": "Reapplication and appeals after a stay extension or status change denial"
    },
    "desc": {
      "ko": "체류기간 연장이나 자격 변경이 불허된 경우, 처분의 근거가 된 사실관계와 그 후 새로 갖춘 요건에 따라 재신청과 불복 중 어떤 절차를 선택할지 살펴봅니다.",
      "en": "How to decide whether to reapply or challenge the refusal of a stay extension or a change of status in Korea, and how to distinguish departure and appeal deadlines."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "foreigner-national-pension-lump-sum-refund-korea-2026",
    "content": "foreigner-national-pension-lump-sum-refund-korea-2026",
    "title": {
      "ko": "E-9·H-2 외국인 근로자의 국민연금 반환일시금 청구",
      "en": "Korean National Pension refunds for E-9 and H-2 workers"
    },
    "desc": {
      "ko": "외국인의 국민연금 반환일시금은 국적·체류자격과 가입 이력에 따라 지급 여부를 판단합니다. 해외에서의 대리 청구와 가입기간 확인, 소멸시효에 따른 청구기한을 설명합니다.",
      "en": "Eligibility for a Korean National Pension refund depends on nationality, immigration status and contribution history. The article covers overseas claims, qualifying periods and limitation deadlines."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "far-east-university-student-job-fair-mou-2026",
    "content": "far-east-university-student-job-fair-mou-2026",
    "section": "news",
    "title": {
      "ko": "극동대학교와 외국인 유학생 취업지원 협약 체결",
      "en": "Employment support agreement with Far East University for international students"
    },
    "desc": {
      "ko": "로연 출입국이민법센터는 극동대학교와 유학생 취업지원 협약을 체결하고 교내 취업 박람회에서 졸업 후 취업 비자에 관한 특강과 개별 상담을 진행했습니다.",
      "en": "Lawyeon signed an agreement with Far East University and held a lecture and individual consultations on work visas at the university’s job fair for international students."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "foreigner-dui-deportation-korea-2026",
    "content": "foreigner-dui-deportation-korea-2026",
    "modified": "2026-12-19",
    "title": {
      "ko": "외국인 음주운전 벌금과 사범심사, 강제출국 기준",
      "en": "DUI fines and immigration removal criteria in Korea"
    },
    "desc": {
      "ko": "음주운전으로 벌금형을 받은 외국인의 사범심사에서 사고 경위와 피해 회복, 과거 처벌과 재위반이 출국조치 판단에 어떻게 반영되는지 살펴봅니다.",
      "en": "How immigration authorities assess a DUI conviction in Korea, including the circumstances of the incident, compensation for harm and prior offences."
    }
  },
  {
    "id": "foreigner-divorce-f6-visa-stay-korea-2026",
    "content": "foreigner-divorce-f6-visa-stay-korea-2026",
    "modified": "2026-12-19",
    "langs": [
      "ko",
      "en",
      "vi"
    ],
    "title": {
      "ko": "한국인 배우자와 이혼 후 F-6 체류 요건",
      "en": "F-6 residence requirements after divorce from a Korean spouse",
      "vi": "Điều kiện cư trú F-6 sau ly hôn với người Hàn Quốc"
    },
    "desc": {
      "ko": "이혼 후 체류는 미성년 자녀 양육과 혼인파탄의 책임 등에 따라 적용 자격이 달라집니다. F-6-2·F-6-3 요건과 협의이혼 후 귀책사유 입증, 이혼소송 중 체류를 설명합니다.",
      "en": "Stay after divorce can depend on child-rearing or responsibility for marital breakdown. The article examines F-6-2 and F-6-3 eligibility, proof after an agreed divorce, and stay during litigation.",
      "vi": "Tư cách cư trú sau ly hôn phụ thuộc vào việc nuôi con hoặc trách nhiệm khiến hôn nhân tan vỡ. Bài viết trình bày điều kiện F-6-2, F-6-3, chứng cứ sau thuận tình ly hôn và cư trú trong thời gian kiện ly hôn."
    }
  },
  {
    "id": "korean-nationality-reinstatement-under-65",
    "content": "korean-nationality-reinstatement-under-65",
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "65세 미만 국적회복의 허가 기준과 외국 국적 포기",
      "en": "Korean nationality reinstatement before 65: eligibility and renouncing foreign citizenship"
    },
    "desc": {
      "ko": "65세 미만 국적회복 신청의 병역기피 목적·품행단정 심사 기준, 외국 국적 포기의무와 예외, 관련 판결 및 신청 시기를 설명합니다.",
      "en": "Nationality reinstatement before 65: military-service evasion, good conduct, court decisions, foreign-nationality renunciation and application timing."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "nationality-reinstatement-procedure-korea-2026",
    "content": "nationality-reinstatement-procedure-korea-2026",
    "langs": [
      "ko",
      "en"
    ],
    "title": {
      "ko": "한국 국적회복과 외국 시민권 유지",
      "en": "Korean nationality reinstatement and retaining foreign citizenship"
    },
    "desc": {
      "ko": "외국 시민권을 유지하며 한국에 정착하려는 동포를 위해 65세 국적회복 요건, F-4 체류 후 신청, 영주귀국 심사와 신원 기록 불일치의 대응을 설명합니다.",
      "en": "Retaining foreign citizenship through Korean nationality reinstatement: returning before 65 on F-4 status, permanent settlement and conflicting identity records."
    },
    "modified": "2026-12-19"
  },
  {
    "id": "foreigner-entry-ban-check-lift-korea-2026",
    "content": "foreigner-entry-ban-check-lift-korea-2026",
    "langs": [
      "ko",
      "en"
    ],
    "modified": "2026-12-19",
    "title": {
      "ko": "출국명령·강제퇴거 후 입국규제 해제와 재입국",
      "en": "Entry-ban relief and re-entry after departure or deportation"
    },
    "desc": {
      "ko": "출국 후 다시 한국에 입국하려는 경우 입국규제의 사유와 기간을 확인하는 방법, 특별해제를 요청할 사정과 사증 발급 요건을 살펴봅니다.",
      "en": "How to check the grounds and duration of a Korean entry ban after departure, assess grounds for early relief and determine which visa requirements still apply."
    }
  },
];

// Publication dates for blog articles (page id -> ISO date). A page is an
// "article" iff its id is a key here. Used for article JSON-LD, article:*
// meta and sitemap <lastmod>.
const ARTICLE_DATES = {
  'korean-nationality-reinstatement-under-65': '2026-09-28',
  'g1-visa-refusal-after-departure-order-cancellation-korea': '2026-09-18',
  'foreigner-drug-use-allegation-non-prosecution-korea': '2026-09-18',
  'f4-visa-dui-departure-order-humanitarian-korea':'2026-09-18',
  'f6-visa-extension-separation-before-divorce-judgment': '2026-09-18',
  'e74-e74r-combined-employment-quota-2026': '2026-09-18',

  'f6-marriage-visa-requirements-status-change-korea':'2026-09-18',
  'foreigner-pension-refund-overseas-case-2026':'2026-09-18',
  'f6-immigration-review-no-departure-order-case-2026':'2026-09-18',
  'korea-business-immigration-visa-guide-d9-4-d9-5-2026':'2026-05-14',
  'foreigner-franchise-business-korea-2026':'2026-05-07',
  'how-to-open-a-business-in-korea-as-a-foreigner-2026':'2026-04-30',
  'korea-permanent-residency-foreign-business-owner-2026':'2026-04-23',
  'chosun-university-student-legal-mou-2026':'2026-04-10',
  'd10-job-seeker-visa-korea-2026':'2026-01-16',
  'foreigner-criminal-fine-deportation-reentry-ban-korea-2026':'2026-06-01',
  'foreigner-immigration-penalty-fine-deportation-korea-2026':'2026-06-01',
  'foreigner-unlawful-stay-voluntary-departure-korea-2026':'2026-06-01',
  'foreigner-immigration-detention-temporary-release-korea-2026':'2026-06-01',
  'visa-extension-change-denial-reapply-appeal-korea-2026':'2026-06-01',
  'foreigner-national-pension-lump-sum-refund-korea-2026':'2026-06-01',
  'far-east-university-student-job-fair-mou-2026':'2026-05-26',
  'foreigner-dui-deportation-korea-2026':'2026-07-01',
  'foreigner-divorce-f6-visa-stay-korea-2026':'2026-07-01',
  'foreigner-entry-ban-check-lift-korea-2026':'2026-07-11',
  'd10-visa-points-system-deduction-korea-2026':'2026-07-18',
  'd10-2-startup-preparation-visa-korea-2026':'2026-07-18',
  'nationality-reinstatement-procedure-korea-2026':'2026-07-16',
};

// 사이트맵 lastmod. 하드코딩한 날짜를 전 페이지에 똑같이 박으면 Google 이
// 신호로 쓰지 않는다. 해당 페이지의 소스(content/<id>.<lang>.html)가 마지막으로
// 커밋된 날을 쓴다. 얕은 복제 등으로 조회에 실패하면 빌드일로 되돌린다.
const { execFileSync } = require('child_process');
const BUILD_DAY = new Date().toISOString().slice(0, 10);
const _lastmodCache = new Map();
function lastCommitDate(relPath) {
  if (_lastmodCache.has(relPath)) return _lastmodCache.get(relPath);
  let d = null;
  try {
    const out = execFileSync('git', ['log', '-1', '--format=%cs', '--', relPath],
      { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(out)) d = out;
  } catch (_) { /* git 없음 또는 이력 없음 */ }
  _lastmodCache.set(relPath, d);
  return d;
}

// 페이지의 사이트맵 lastmod: 기사면 발행일, 그 외에는 소스의 마지막 커밋일.
function pageLastmod(page) {
  if (page.modified) return page.modified;
  const langs = page.langs || LANGS;
  const dates = langs
    .map((l) => lastCommitDate(`content/${page.content}.${l}.html`))
    .filter(Boolean)
    .sort();
  return dates.length ? dates[dates.length - 1] : (ARTICLE_DATES[page.id] || BUILD_DAY);
}

// Strip the brand suffix from a page title for use as a bare headline.
function stripBrand(title) {
  return title
    .replace(/ — Law Firm Lawyeon$/, '')
    .replace(/ — 법무법인 로연$/, '')
    .replace(/ — Lawyeon$/, '');
}

// Per-page og:image: first blog image in the body, else the default og image.
function pageOgImage(bodyHtml) {
  const m = bodyHtml.match(/__BASE__images\/blog\/([^"']+)/);
  return m ? SITE + '/images/blog/' + m[1] : SITE + '/images/og-image.png';
}

// Extract FAQ q/a pairs from an article body. FAQ blocks look like
// <div class="qa"><div class="q">Q</div><div class="a">A</div></div>.
function extractFaqs(bodyHtml) {
  const pairs = [];
  const re = /<div class="qa"><div class="q">([\s\S]*?)<\/div><div class="a">([\s\S]*?)<\/div><\/div>/g;
  let m;
  const clean = (s) => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  while ((m = re.exec(bodyHtml)) !== null) {
    pairs.push({ q: clean(m[1]), a: clean(m[2]) });
  }
  return pairs;
}

// BlogPosting (+ FAQPage when FAQs exist) structured data for an article.
function articleJsonLd(page, lang, canonical, bodyHtml, ogImage) {
  const date = ARTICLE_DATES[page.id];
  const org = lang === 'ko' ? '법무법인 로연' : 'Law Firm Lawyeon';
  const blogPosting = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: stripBrand(page.title[lang]),
    description: page.desc[lang],
    inLanguage: lang,
    datePublished: date,
    dateModified: (lang === 'ko' && page.modifiedKo) || page.modified || date,
    image: ogImage,
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonical },
    author: { '@type': 'Organization', name: org },
    publisher: {
      '@type': 'Organization',
      name: org,
      logo: { '@type': 'ImageObject', url: SITE + '/images/og-image.png' },
    },
  };
  const faqs = extractFaqs(bodyHtml);
  let obj;
  if (faqs.length >= 1) {
    const faqPage = {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faqs.map((f) => ({
        '@type': 'Question',
        name: f.q,
        acceptedAnswer: { '@type': 'Answer', text: f.a },
      })),
    };
    obj = [blogPosting, faqPage];
  } else {
    obj = blogPosting;
  }
  return '<script type="application/ld+json">\n' + JSON.stringify(obj, null, 2) + '\n</' + 'script>';
}

// BreadcrumbList structured data: Home > Insights > Article.
function breadcrumbJsonLd(page, lang, canonical) {
  const home = SITE + HOME_URL[lang];
  const section = page.section || 'insights';
  const sectionUrl = home + '#' + HOME_SECTIONS[section];
  const insightsName = section === 'newsletters' ? (lang === 'ko' ? '뉴스레터' : 'Newsletters')
    : section === 'cases' ? (lang === 'ko' ? '최근 업무사례' : 'Recent Cases')
    : section === 'news' ? (lang === 'ko' ? '로연 소식' : 'Lawyeon News')
    : (lang === 'ko' ? '인사이트' : (lang === 'vi' ? 'Thông tin pháp lý' : 'Insights'));
  const obj = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: home },
      { '@type': 'ListItem', position: 2, name: insightsName, item: sectionUrl },
      { '@type': 'ListItem', position: 3, name: stripBrand(page.title[lang]), item: canonical },
    ],
  };
  return '<script type="application/ld+json">\n' + JSON.stringify(obj, null, 2) + '\n</' + 'script>';
}

// LegalService structured data (JSON-LD) for the homepage.
function legalServiceJsonLd(lang) {
  const S = STRINGS[lang];
  const obj = {
    '@context': 'https://schema.org',
    '@type': 'LegalService',
    // 조직 이름은 WebSite.name·og:site_name·<title> 과 글자 하나까지 같아야 한다.
    // 브랜드 표기(brandName + brandSub)를 이어 붙이면 'Visa &' 가 들어가 미세하게
    // 달라지고, Google 은 이름 후보가 둘이면 판단을 보류한다.
    name: SITE_NAME,
    alternateName: SITE_NAME_ALT,
    // 홈이 /main 에서 도메인 루트로 옮겨졌다.
    url: SITE + HOME_URL[lang],
    telephone: '+82-2-2039-0544',
    email: 'seoul@lawyeon.com',
    image: SITE + '/images/og-image.png',
    areaServed: { '@type': 'Country', name: lang === 'en' ? 'South Korea' : '대한민국' },
    address: [
      { '@type': 'PostalAddress', streetAddress: lang === 'en' ? '164 Gonghang-daero, Gangseo-gu, 5F #503' : '강서구 공항대로 164, 5층 503호',
        addressLocality: lang === 'en' ? 'Seoul' : '서울', addressCountry: 'KR' },
      { '@type': 'PostalAddress', streetAddress: lang === 'en' ? '1 Junbeop-ro, Dong-gu, 3F' : '동구 준법로 1, 3층',
        addressLocality: lang === 'en' ? 'Gwangju' : '광주', addressCountry: 'KR' },
    ],
    openingHoursSpecification: {
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
      opens: '09:00', closes: '18:00',
    },
    priceRange: '₩₩',
    sameAs: ['https://lawyeon.com/'],
  };
  return '<script type="application/ld+json">\n' + JSON.stringify(obj, null, 2) + '\n</' + 'script>';
}

// WebSite structured data — the primary signal Google uses to show a site name
// (instead of the bare domain) in search results and AI overviews.
function websiteJsonLd(lang) {
  const S = STRINGS[lang];
  const obj = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: S.siteName,
    alternateName: S.siteNameAlt,
    url: SITE + '/',
  };
  return '<script type="application/ld+json">\n' + JSON.stringify(obj, null, 2) + '\n</' + 'script>';
}

// Relative link from a page in `fromLang` to the same page id in `toLang`.
function relPath(fromLang, toLang, id) {
  const up = fromLang === 'en' ? '' : '../';
  return up + LANG_DIR[toLang] + id;
}

function langToggle(lang, id, langs, isHome) {
  langs = langs || LANGS;
  const labels = { en: 'EN', ko: 'KO', vi: 'VI' };
  const names = { en: 'English', ko: '한국어', vi: 'Tiếng Việt' };
  // Always offer EN/KO (muted when a page lacks one); show Vietnamese only
  // for pages that actually have a Vietnamese version.
  const display = ['ko', 'en'];
  if (langs.indexOf('vi') >= 0) display.push('vi');
  const muted = (t) => `<span style="color:var(--rule-d)">${t}</span>`;
  return display.map((l) => {
    if (langs.indexOf(l) < 0) return muted(labels[l]);
    const href = isHome ? HOME_URL[l] : (l === lang ? id : relPath(lang, l, id));
    return `<a href="${href}" lang="${l}" hreflang="${l}" aria-label="${names[l]}"${l === lang ? ' class="active" aria-current="true"' : ''}>${labels[l]}</a>`;
  }).join('<span class="sep" aria-hidden="true">|</span>');
}

// Articles are published in Korean and English together. Check before writing
// any output so a missing translation cannot silently produce a partial release.
function validateArticleLanguages() {
  const errors = [];
  for (const page of PAGES) {
    if (!Object.prototype.hasOwnProperty.call(ARTICLE_DATES, page.id)) continue;
    for (const lang of ['ko', 'en']) {
      const file = path.join(ROOT, 'content', `${page.content}.${lang}.html`);
      if (!(page.langs || LANGS).includes(lang)) errors.push(`${page.id}: missing ${lang} in langs`);
      if (!fs.existsSync(file) || !fs.readFileSync(file, 'utf8').trim()) {
        errors.push(`${page.id}: missing or empty ${lang} article`);
      }
      if (!page.title?.[lang]?.trim()) errors.push(`${page.id}: missing ${lang} title`);
      if (!page.desc?.[lang]?.trim()) errors.push(`${page.id}: missing ${lang} description`);
    }
  }
  if (errors.length) throw new Error(`Articles require Korean and English versions:\n${errors.join('\n')}`);
}

function build() {
  validateArticleLanguages();
  let count = 0;
  for (const page of PAGES) {
    const langs = page.langs || LANGS;
    const hasEn = langs.indexOf('en') >= 0;
    const hasKo = langs.indexOf('ko') >= 0;
    const hasVi = langs.indexOf('vi') >= 0;
    const altEn = hasEn ? pageUrl(page, 'en') : pageUrl(page, 'ko');
    const altKo = hasKo ? pageUrl(page, 'ko') : pageUrl(page, 'en');
    const hreflangVi = hasVi ? `<link rel="alternate" hreflang="vi" href="${SITE}/vi/${page.id}">` : '';
    for (const lang of langs) {
      const base = lang === 'en' ? '' : '../';
      const out = `${LANG_DIR[lang]}${page.home ? 'index' : page.id}.html`;
      const canonical = pageUrl(page, lang);
      const S = STRINGS[lang];
      const bodyHtml = read(`content/${page.content}.${lang}.html`);

      const isArticle = Object.prototype.hasOwnProperty.call(ARTICLE_DATES, page.id);
      const date = ARTICLE_DATES[page.id];
      const ogImage = isArticle ? pageOgImage(bodyHtml) : SITE + '/images/og-image.png';

      const scripts = (page.supabase ? SUPABASE_SCRIPTS + '\n' : '') + SCRIPTS + (page.home ? '\n' + HOME_SCRIPT : '');
      let doc = HEAD + '\n' + HEADER + '\n' + bodyHtml + '\n' + FOOTER[lang] + '\n' + scripts + '\n</body>\n</html>\n';
      const subs = {
        '__SITE_CSS_URL__': SITE_CSS_URL,
        '__FONT_PRELOADS__': fontPreloads(lang),
        '__LANG__': lang,
        '__TITLE__': isArticle ? stripBrand(page.title[lang]) : page.title[lang],
        '__DESC__': page.desc[lang],
        '__CANONICAL__': canonical,
        '__ALT_EN__': altEn,
        '__ALT_KO__': altKo,
        '__HREFLANG_VI__': hreflangVi,
        '__NAV_HOME__': NAV_HOME[lang],
        '__HOME__': HOME_URL[lang],
        '__DOMAIN__': DOMAIN,
        '__BRAND_NAME__': S.brandName,
        '__BRAND_SUB__': S.brandSub,
        '__NAV_EXPERTISE__': S.navExpertise,
        '__EXPERTISE_CURRENT__': page.id.startsWith('expertise-') ? ' class="expertise-current"' : '',
        '__PAGE_STYLES__': page.expertise ? `<link rel="stylesheet" href="${assetUrl('css/expertise.css')}">` : (page.home ? HOME_CSS : ''),
        '__NAV_INSIGHTS__': S.navInsights,
        '__NAV_CASE_STUDIES__': S.navCaseStudies,
        '__NAV_CASES__': S.navCases,
        '__NEWS_CURRENT__': ['newsletters', 'news'].includes(page.section) ? ' class="news-current"' : '',
        '__NAV_CONSULT__': S.navConsult,
        '__NAV_LABEL__': S.navLabel,
        '__LANG_LABEL__': lang === 'ko' ? '언어 선택' : 'Language selection',
        '__MENU_OPEN__': lang === 'ko' ? '전체 메뉴 열기' : 'Open navigation',
        '__MENU_CLOSE__': lang === 'ko' ? '전체 메뉴 닫기' : 'Close navigation',
        '__CONTACT_CURRENT__': ['consultation', 'booking', 'corporate-advisory'].includes(page.id) ? ' class="contact-current"' : '',
        '__LANGTOGGLE__': langToggle(lang, page.id, langs, !!page.home),
        '__OG_SITE_NAME__': S.siteName,
        '__JSONLD__': page.jsonld ? legalServiceJsonLd(lang) : '',
        // WebSite 구조화 데이터는 홈에만 넣는다. Google 은 사이트 이름을 홈페이지에서만
        // 읽고, 하위 페이지에 url 이 루트인 WebSite 를 함께 실으면 그 페이지의 canonical
        // 과 어긋나는 선언이 51개 생긴다.
        '__WEBSITE_JSONLD__': page.home ? websiteJsonLd(lang) : '',
        '__SITE_VERIFICATION__': page.home ? '\n' + SITE_VERIFICATION_TAGS.join('\n') : '',
        '__OG_TYPE__': isArticle ? 'article' : 'website',
        '__OG_IMAGE__': ogImage,
        '__ARTICLE_META__': isArticle
          ? '<meta property="article:published_time" content="' + date + '"><meta property="article:modified_time" content="' + ((lang === 'ko' && page.modifiedKo) || page.modified || date) + '">'
          : '',
        '__ARTICLE_JSONLD__': isArticle
          ? articleJsonLd(page, lang, canonical, bodyHtml, ogImage) + '\n' + breadcrumbJsonLd(page, lang, canonical)
          : '',
      };
      for (const [k, v] of Object.entries(subs)) doc = replaceAll(doc, k, v);
      doc = replaceAll(doc, '__BASE__', base); // last: appears in head/footer/body
      // Do not label a single-language article as an unavailable translation.
      if (!hasEn) doc = doc.replace(/<link rel="alternate" hreflang="en"[^>]*>\n?/g, '');
      if (!hasKo) doc = doc.replace(/<link rel="alternate" hreflang="ko"[^>]*>\n?/g, '');

      if (/href="[^"]*__[A-Z][A-Z_]*__/.test(doc)) throw new Error('Unresolved link in ' + out);
      const dest = path.join(ROOT, out);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, doc, 'utf8');
      console.log('built', out);
      count++;
    }
  }
  writeListRedirects();
  // Policy content is authored separately; keep its shared navigation and assets current.
  const sharedPolicyHeader = read('ko/index.html').match(/<header class="header">[\s\S]*?<\/header>\s*<dialog id="site-navigation"[\s\S]*?<\/dialog>/)[0];
  for (const id of STATIC_PAGES) {
    const file = `${id}.html`;
    const doc = read(file);
    const cssLink = /href="\/css\/site\.css(?:\?[^"]*)?"/g;
    if (!cssLink.test(doc)) throw new Error(`Missing shared stylesheet in ${file}`);
    const updated = doc
      .replace(/^<link [^>]*(?:fonts\.(?:googleapis|gstatic)\.com|\/css\/fonts\/)[^>]*>\r?\n/gm, '')
      .replace(/<link rel="stylesheet" href="\/css\/site\.css[^"]*">/, `${fontPreloads('ko')}\n<link rel="stylesheet" href="${SITE_CSS_URL}">`)
      .replace(/href="\/css\/legal\.css(?:\?[^"]*)?"/g, `href="${assetUrl('css/legal.css')}"`)
      .replace(/<header class="header">[\s\S]*?<\/header>(?:\s*<dialog id="site-navigation"[\s\S]*?<\/dialog>)?/, sharedPolicyHeader)
      .replace(/<script src="\/js\/site\.js(?:\?[^\"]*)?"><\/script>/, SCRIPTS);
    if (updated !== doc) fs.writeFileSync(path.join(ROOT, file), updated, 'utf8');
  }
  // ---- sitemap.xml + robots.txt ----
  const sitemap = '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' +
    // 빌드 대상은 아니지만 상시 공개되고 푸터에서 링크되는 문서들.
    STATIC_PAGES.map((p) => `  <url>\n    <loc>${SITE}/${p}</loc>\n    <lastmod>${BUILD_DAY}</lastmod>\n  </url>`).join('\n') + '\n' +
    PAGES.filter(p => !p.legacy).map(p => {
      const langs = p.langs || LANGS;
      const lastmod = pageLastmod(p);
      const locs = [];
      if (langs.indexOf('en') >= 0) locs.push(pageUrl(p, 'en'));
      if (langs.indexOf('ko') >= 0) locs.push(pageUrl(p, 'ko'));
      if (langs.indexOf('vi') >= 0) locs.push(pageUrl(p, 'vi'));
      let alts = '';
      if (langs.indexOf('en') >= 0) alts += `    <xhtml:link rel="alternate" hreflang="en" href="${pageUrl(p, 'en')}"/>\n`;
      if (langs.indexOf('ko') >= 0) alts += `    <xhtml:link rel="alternate" hreflang="ko" href="${pageUrl(p, 'ko')}"/>\n`;
      if (langs.indexOf('vi') >= 0) alts += `    <xhtml:link rel="alternate" hreflang="vi" href="${pageUrl(p, 'vi')}"/>\n`;
      const xdefault = langs.indexOf('en') >= 0 ? pageUrl(p, 'en') : pageUrl(p, 'ko');
      alts += `    <xhtml:link rel="alternate" hreflang="x-default" href="${xdefault}"/>\n`;
      return locs.map((loc) => `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${lastmod}</lastmod>\n` + alts + `  </url>`).join('\n');
    }).join('\n') + '\n</urlset>\n';
  fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), sitemap, 'utf8');
  // 폐지 페이지는 robots.txt 로 막지 않는다. Disallow 는 크롤링만 막을 뿐
  // 색인 제거 수단이 아니며, 오히려 Google 이 페이지에 들어가지 못해
  // <meta name="robots" content="noindex"> 를 읽지 못한다. 이미 색인된 URL 은
  // 그대로 남는다. 색인에서 빼려면 크롤을 허용하고 noindex 를 읽히게 해야 한다.
  fs.writeFileSync(path.join(ROOT, 'robots.txt'),
    'User-agent: *\nAllow: /\n\nSitemap: ' + SITE + '/sitemap.xml\n', 'utf8');
  console.log('built sitemap.xml, robots.txt');

  console.log(`\nDone. ${count} page(s) generated.`);
}

build();
