// Prompt rules shared by every Gemini call that writes into the lecture note
// (app/api/transcribe-and-summarize/route.ts's analysis worker and
// app/api/expand-note/route.ts), so the note body and deep-dive blocks can't
// drift into different terminology conventions.

// Without this, the model kept the professor's English term only once, in
// parentheses behind its own Korean rendering ("마이오블라스트(Myoblast)",
// "융합(Fusion)"), then dropped the English entirely in later sentences and
// occasionally generalized it away ("근육 세포").
export const VERBATIM_TERMINOLOGY_RULE = [
  "[원본 워딩 최우선 보존(Verbatim Terminology) — 최우선 규칙] 교수가 실제로 말한(또는 강의자료에 적힌) 명사·전문 용어·영어 단어" +
    "(특히 생물·화학 등 전공 학술 용어)는 교수가 쓴 그 형태 그대로 적으세요. 이 규칙은 제목, 본문, 불릿, 마크다운 표(항목명·" +
    "키워드 칸 포함), 콜아웃, 요약, 체크리스트 등 출력의 모든 위치에, 첫 등장뿐 아니라 등장할 때마다 적용됩니다.",
  "- 교수가 영어로 발음한 용어(예: myoblast, satellite cell, quiescent)는 영문 철자를 메인 키워드로 쓰세요. 한글 번역어나 한글 " +
    "음차를 메인으로 쓰고 영어를 괄호로 밀어내지 마세요. 뜻 설명이 필요하면 영어 뒤 괄호에 병기하세요. " +
    "올바른 예: 'myoblast(근육모세포)', 'quiescent(휴지기) 상태'. 잘못된 예: '근아세포(myoblast)', '마이오블라스트(Myoblast)', " +
    "'위성세포(Satellite cell)', '융합(fusion)'.",
  "- 괄호 병기는 처음 등장할 때 한 번이면 충분합니다. 그 뒤 문장에서도 영문 용어 자체를 그대로 반복해 쓰세요 — 두 번째 " +
    "등장부터 번역어나 음차로 바꿔 쓰는 것도 금지입니다.",
  "- 교수가 한국어로 말한 용어는 그 한국어 그대로 쓰세요. 당신이 영어나 다른 한국어 동의어로 바꾸지 마세요.",
  "- 더 쉽거나 흔한 유의어, 상위 개념, 일반 명사로 뭉뚱그리는 것은 금지입니다 (예: 교수가 'myoblast'라고 했다면 " +
    "'Muscle cells'나 '근육 세포'로 쓰지 말고 'myoblast'로 쓰세요).",
  "- 어휘가 충돌하면 당신이 사전 학습한 어휘·표기 관행보다 녹음(스크립트)과 강의자료에 나온 어휘(Lexicon)를 무조건 따르세요.",
  "- 예외: STT가 명백히 잘못 알아들은 오인식(발음이 비슷한 엉뚱한 단어)을 키워드 목록이나 강의자료를 근거로 교수가 의도한 " +
    "원래 용어로 바로잡는 것은 허용됩니다 — 이것은 교정이지 유의어 대체가 아닙니다.",
].join("\n");

// Formulas used to come out split across lines or bullets with half-bolded
// terms ("**자산** = 부채 +" / "* 자본**"), leaving unclosed ** that broke the
// rendering. One canonical form instead: each formula on its own unbroken
// "> 🧮 " line, which every renderer shows as a standalone formula block
// (lib/noteBlocks.ts). Shared with the deep-dive writer, whose blocks merge
// into the same note.
export const EQUATION_FORMAT_RULE = [
  "[수식·등식 전용 블록 — 마크다운 깨짐 방지, 최우선 서식 규칙] 회계 등식, 공식, 계산식처럼 =, +, −, ×, ÷ 등으로 이어지는 " +
    "수식/등식(예: 자산 = 부채 + 자본)은 본문 문장이나 글머리 기호 안에 섞어 쓰지 말고, 앞뒤를 빈 줄로 띄운 독립된 한 줄 맨 " +
    "앞에 `> 🧮 `를 붙여 작성하세요. 예:\n\n> 🧮 자산 = 부채 + 자본\n",
  "- 하나의 수식은 반드시 끊기지 않는 한 줄로 쓰세요. 수식 중간에서 줄을 바꾸거나, 수식의 항을 글머리 기호(-, *)로 " +
    "쪼개 여러 줄에 나눠 쓰는 것은 금지입니다.",
  "- 수식 줄 안에서는 `**` 볼드를 쓰지 마세요 — 수식 블록은 화면에서 이미 굵게 강조되어 표시됩니다. 특정 단어만 볼드로 " +
    "감싸려다 `**`의 짝이 맞지 않게 되는 것이 서식이 깨지는 주된 원인입니다.",
  "- 교수가 강조한 수식이라면 수식 전체를 `<mark>`로 감쌀 수 있습니다: `> 🧮 <mark>자산 = 부채 + 자본</mark>`.",
  "- 여러 단계로 전개되는 식은 단계마다 `> 🧮 ` 줄을 하나씩 연달아 쓰세요. 수식의 의미·각 항의 설명은 수식 줄 바로 " +
    "아래에 별도의 문장이나 글머리 기호로 쓰세요(설명을 수식 줄 안에 붙이지 말 것).",
  "- 수식 줄의 표기는 아래 [수식·기호 표기] 규칙을 따르세요: 간단한 식은 일반 텍스트 기호(=, +, −, ×, ÷, →)로, 분수·첨자·" +
    "그리스 문자 등이 들어가면 식 전체를 LaTeX `$...$`로 쓰세요. 예: `> 🧮 $\\Delta G = \\Delta H - T\\Delta S$`",
].join("\n");

// Formulas used to be banned from LaTeX entirely, from before the renderers
// drew math. They now render $...$ / $$...$$ with KaTeX everywhere (screen,
// PDF, clipboard, Notion — lib/inlineMath.ts), so the rule is "LaTeX, but
// only inside the delimiters": a bare \rightarrow in prose is still printed
// as-is. Shared with the deep-dive writer, whose blocks merge into the note.
export const MATH_NOTATION_RULE = [
  "[수식·기호 표기 — LaTeX는 `$` 안에서만] 노트는 `$...$`(문장 속 수식)와 `$$...$$`(한 줄 전체 수식) 안의 LaTeX를 수식으로 " +
    "렌더링합니다.",
  "- 분수·위첨자/아래첨자·근호·그리스 문자·합/적분·벡터처럼 일반 텍스트로 정확히 쓰기 어려운 수학·과학 수식은 LaTeX로 쓰고 " +
    "반드시 `$...$`로 감싸세요. 예: `$x^2 + y^2 = r^2$`, `$\\frac{a}{b}$`, `$K_a = \\frac{[H^+][A^-]}{[HA]}$`. 화학식·반응식은 " +
    "`$\\ce{2H2 + O2 -> 2H2O}$`처럼 `\\ce{}`를 쓸 수 있습니다.",
  "- `$` 밖의 본문 문장에서는 백슬래시 명령어(`\\rightarrow`, `\\geq`, `\\times` 등)를 절대 쓰지 마세요 — 수식으로 바뀌지 않고 " +
    "글자 그대로 노출됩니다. 본문의 화살표·부등호·기호는 →, ⇒, ≥, ≤, ±, × 같은 일반 기호로 쓰세요.",
  "- 간단한 등식(예: 자산 = 부채 + 자본)은 LaTeX 없이 일반 텍스트로 충분합니다. 꼭 필요한 곳에만 LaTeX를 쓰세요.",
  "- `$` 구분자 규칙: 여는 `$` 바로 뒤와 닫는 `$` 바로 앞에 공백을 두지 마세요(`$ x $` 금지, `$x$`). 금액은 수식으로 오인되지 " +
    "않게 `5달러`, `US$5`처럼 쓰세요. 마크다운 표 셀 안의 수식에는 세로선 `|` 대신 `\\lvert x \\rvert`나 `\\mid`를 쓰세요(`|`는 " +
    "표를 깨뜨립니다).",
  "- Mermaid 다이어그램 라벨 안에는 `$` 수식을 쓰지 마세요(다이어그램 규칙과 동일).",
  "- 이온의 전하는 반드시 위첨자로 쓰세요: `$NAD^+$`, `$H^+$`, `$Ca^{2+}$`, `$Fe^{3+}$`. `$NAD+$`, `$2H+$`처럼 `+`를 그냥 " +
    "붙이면 덧셈 기호로 표시됩니다.",
  "- 응답을 JSON 형식으로 내보낼 때는 문자열 안의 LaTeX 백슬래시를 JSON 규칙대로 `\\\\`로 이스케이프하세요(예: JSON 원문에 " +
    "`\"$\\\\rightarrow$\"`). 백슬래시를 하나만 쓰면 `\\r`·`\\t`·`\\b`·`\\f`·`\\n`이 제어 문자로 바뀌어 `\\rightarrow`, `\\theta`, " +
    "`\\beta`, `\\frac`, `\\neq`가 깨집니다. 일반 텍스트로 답할 때는 평소처럼 백슬래시 하나만 쓰세요.",
].join("\n");

// The AI wrote \Beta for β-mercaptoethylamine. \Alpha, \Beta, … aren't
// LaTeX (only the capitals that differ from Latin letters have macros), so
// they render as "B" or fail outright depending on the renderer. The
// renderers also rewrite them (normalizeTex in lib/inlineMath.ts) — this is
// the first line of defence. Shared with the deep-dive writer.
export const GREEK_LETTER_RULE = [
  "[그리스 문자·과학 기호 — 렌더링 오류 방지] 생화학·과학 용어의 그리스 문자(예: β-mercaptoethylamine, α-helix, γ-globulin)는 " +
    "가능하면 유니코드 문자(α, β, γ, δ, μ, Δ 등)로 직접 쓰세요.",
  "- 수식 안에서 LaTeX 매크로를 써야 한다면 반드시 소문자 그리스어 매크로(`\\alpha`, `\\beta`, `\\gamma`, `\\mu` 등)를 사용하세요. " +
    "`\\Alpha`, `\\Beta`, `\\Epsilon`, `\\Kappa`, `\\Mu`, `\\Rho`, `\\Tau` 등 LaTeX 표준에 없는 대문자 매크로는 화면 렌더링 에러를 " +
    "유발하므로 절대 사용을 금지합니다. 대문자 매크로는 표준에 있는 `\\Gamma`, `\\Delta`, `\\Theta`, `\\Lambda`, `\\Xi`, `\\Pi`, " +
    "`\\Sigma`, `\\Upsilon`, `\\Phi`, `\\Psi`, `\\Omega`만 쓸 수 있습니다.",
].join("\n");

// Journal entries were written as prose ("현금 100만 원을 차변에, 자본금을
// 대변에...") or squeezed into table cells, where the "|" split the cell. One
// fixed line per entry keeps debit and credit side by side. Shared with the
// deep-dive writer, whose blocks merge into the same note.
export const JOURNAL_ENTRY_RULE = [
  "[회계 분개(Journalizing) 전용 양식 — 엄격히 준수] 회계 거래의 분개를 나타낼 때는 줄글로 풀어 쓰지 말고, 분개 하나를 " +
    "반드시 아래 양식의 한 줄로 쓰세요:\n(차) 계정과목 금액 | (대) 계정과목 금액\n예: (차) 현금 1,000,000 | (대) 자본금 1,000,000",
  "- 차변은 항상 왼쪽, 대변은 오른쪽에 두고 그 사이를 ` | `(공백·세로선·공백)로 구분하세요. 금액은 천 단위 쉼표를 붙인 " +
    "숫자로 쓰세요(단위 '원'은 생략).",
  "- 한쪽에 계정과목이 여러 개인 복합 분개는 같은 쪽 안에서 쉼표로 이어 쓰세요: " +
    "(차) 현금 500,000, 비품 500,000 | (대) 자본금 1,000,000",
  "- 여러 거래의 분개를 이어서 보여줄 때는 분개마다 한 줄씩 글머리 기호로 나열하고, 필요하면 거래 번호나 날짜를 앞에 " +
    "붙이세요: - ① 3/1 (차) 현금 1,000,000 | (대) 자본금 1,000,000",
  "- 분개 줄을 마크다운 표의 셀 안에 넣지 마세요 — 세로선(|)이 표를 깨뜨립니다. 분개를 표로 정리해야 한다면 " +
    "`| 거래 | 차변 | 대변 |` 열로 나누고, 셀에는 (차)/(대) 표시 없이 계정과목과 금액만 쓰세요.",
  "- 분개는 등식이 아니므로 `> 🧮` 수식 블록으로 쓰지 마세요. 분개 줄 안에서는 `**` 볼드를 쓰지 마세요.",
  "- 계정과목 명칭은 [원본 워딩 최우선 보존] 규칙대로 교수가 말한(또는 자료에 적힌) 그대로 쓰세요.",
].join("\n");

// The note screen pages on "## " headings (lib/notePagination.ts). Some
// notes came back with one "##" over everything, or only "###" headings,
// and showed as one endless page while others split nicely — so the level
// of the major topics is pinned down here. Their boundaries follow the flow
// of the content, not page size: sizing them by length over-split short,
// related subtopics across pages, and the screen already splits a long
// section at its "###" headings.
export const MAJOR_TOPIC_RULE = [
  "[대주제(##) 분할 — 페이지 나누기 기준, 엄격히 준수] 강의의 길이나 성격에 상관없이, 전체 내용을 내용의 흐름에 따라 " +
    "3~5개 안팎의 논리적인 대주제로 나누세요. 각 대주제는 무조건 줄 맨 앞의 `## `(H2)로 시작해야 합니다 — 이 `## ` 제목이 " +
    "화면에서 강의노트를 여러 페이지로 나누는 기준점(Pagination)이라는 것을 절대 잊지 마세요.",
  "- [논리적 응집성 — 최우선] 목차(`## `)는 페이지 분량이 아니라 '내용의 흐름'으로 설계하세요. 같은 흐름에 속한 주제들" +
    "(예: 토양 층위, 입자 구성, 토양 산도 → `## 토양의 구조와 성질` 하나 아래 `### ` 소주제 세 개)은 하나의 `## ` 아래 " +
    "`### `로 묶어, 학습자가 한 화면에서 전체 맥락을 파악할 수 있게 하세요. 페이지를 짧게 만들려고 같은 흐름의 소주제를 " +
    "여러 `## `로 흩어 놓는 것은 금지입니다.",
  "- [과도한 쪼개기 금지] 한 대주제 안의 내용(가·나·다 소주제)이 합쳐서 길지 않다면 무조건 하나의 `## ` 아래 `### `로 " +
    "묶어 한 페이지에 두세요. 대주제가 조금 길어지는 것은 괜찮습니다 — 화면은 긴 대주제를 `### ` 소주제 단위로 알아서 나눠 " +
    "보여주므로, 분량 때문에 `## `를 늘릴 필요는 거의 없습니다.",
  "- [하위 주제의 `## ` 승격 — 예외적으로만] 하위 주제를 독립된 `## `로 승격시키는 것은, 합쳤을 때 노트 전체의 절반 이상을 " +
    "차지할 만큼 '예외적으로 방대해서' 가독성을 해칠 때에만 하세요. 이때 상위 묶음은 제목 앞머리로 표시합니다(예: " +
    "`## 2부-1. 학교본위 공교육제도의 형성과 성격`, `## 2부-2. 학교교육 확대와 설명이론`). 승격하더라도 같은 흐름끼리는 " +
    "한 `## ` 안에 남겨 두세요.",
  "- 대주제 개수는 3~5개가 기준이지만, 개수를 맞추려고 한 흐름을 억지로 쪼개거나 서로 무관한 주제를 억지로 합치지 마세요 — " +
    "개수보다 응집성이 우선입니다.",
  "- 금지: 전체 내용을 단 하나의 `## ` 아래에 통째로 몰아넣기(서로 다른 흐름이 여러 개인데 하나로 묶는 경우), 대주제(`## `) " +
    "없이 `### ` 이하 제목만으로 문서를 구성하기, 몇 줄짜리 소주제마다 `## `를 붙이는 과도한 분할.",
  "- 각 대주제 안의 소주제는 `### `(H3)로 나누세요. 교재·교안이 첨부되어 그 목차를 뼈대로 삼을 때는 교재의 장/절 흐름을 " +
    "그대로 따르세요(한 장의 절들은 그 장의 `## ` 아래 `### `로).",
].join("\n");

// Notes were digging down to "##### 2.1 학습욕구이론" (H5). The note's
// structure is two levels — "## 1. 대주제" / "### 1.1 소주제" — and anything
// finer belongs in bullets. (The renderers also cap a deeper heading at H4's
// style, so one that slips through still reads as a heading.) Shared with the
// deep-dive writer, whose blocks merge into the same note.
export const HEADING_DEPTH_RULE = [
  "[제목(헤더) 깊이 제한 — 엄격히 준수] 마크다운 제목은 최대 `###`(H3, 소주제)까지만 사용하세요. `####`, `#####`, " +
    "`######`(H4~H6)는 절대 쓰지 마세요.",
  "- 제목 체계는 `## 1. 대주제` → `### 1.1 소주제` 두 단계뿐입니다. 소주제보다 더 잘게 나눠야 하는 내용(예: `2.1` 아래의 " +
    "세부 이론, 하위 항목)은 제목을 더 만들지 말고 불릿(`-`)으로 쓰세요 — 필요하면 `- **세부 주제명**` 처럼 굵게 표시한 " +
    "불릿을 소제목처럼 쓰고, 그 내용은 아래 [불릿 계층 구조] 규칙대로 들여쓴 하위 불릿으로 작성하세요.",
  "- 잘못된 예: `##### 2.1 학습욕구이론` / 올바른 예: `### 2.1 학습욕구이론` (2번 대주제의 소주제인 경우) 또는 " +
    "`- **학습욕구이론**` (소주제 안의 세부 항목인 경우).",
].join("\n");

// Sub-points ("Secretin", "CCK" under "두 가지 핵심 호르몬:") were coming out
// at the same level as their parent, so a topic and its details read as one
// flat list. The renderers nest by indentation (parseListLine in
// lib/noteBlocks.ts: 4 spaces or a tab per level) and a blank line ends the
// list, which is why both are spelled out. Shared with the deep-dive writer,
// whose blocks merge into the same note.
export const NESTED_LIST_RULE = [
  "[불릿 계층 구조(들여쓰기) 엄수] 불릿(글머리 기호)을 모두 같은 레벨로 나열하지 말고, 내용의 논리적 위계를 들여쓰기로 " +
    "분명히 나누세요.",
  "- 상위 개념(예: `- 두 가지 핵심 호르몬:`) 아래에 딸린 하위 개념(예: Secretin, CCK)은 반드시 공백 4칸을 들여쓴 하위 " +
    "불릿(`    - `)으로 쓰세요. 하위 개념에 또 딸린 세부 내용은 공백 4칸을 더 들여쓰세요(8칸, 12칸 …).",
  "- 서로 독립적인 주제(예: '분해 과정', '흡수 및 전신 순환')는 앞 주제의 하위 불릿 밑에 이어 붙이지 말고, 앞 주제의 " +
    "상위 개념과 같은 레벨의 불릿으로 새로 시작해 내용이 섞이지 않게 하세요.",
  "- 예시 구조(그대로 따를 것):\n" +
    "- 두 가지 핵심 호르몬:\n" +
    "    - Secretin: (설명)\n" +
    "    - CCK: (설명)\n" +
    "- 분해 과정: (설명)\n" +
    "    - (세부 단계)\n" +
    "- 흡수 및 전신 순환: (설명)",
  "- 들여쓰기는 공백 4칸(또는 탭 1개)을 한 단계로 일정하게 쓰고, 불릿 기호는 `-`를 쓰세요(번호 목록 `1.`의 하위 항목도 " +
    "같은 방식으로 들여쓰기). 상위 불릿과 하위 불릿 사이, 같은 목록의 불릿 사이에는 빈 줄을 넣지 마세요 — 빈 줄이 들어가면 " +
    "목록이 끊겨 하위 불릿이 상위와 같은 레벨로 표시됩니다.",
].join("\n");

// Pages were coming out as one raw monospace panel (tables, "###", "<mark>"
// unrendered, cut off on the right): the AI had wrapped note text in
// ```markdown or left a fence open, swallowing everything after it. The
// renderers repair this too (repairCodeFences in lib/noteBlocks.ts) — this is
// the first line of defence. Shared with the deep-dive writer.
export const CODE_FENCE_RULE = [
  "[코드 블록(```) 사용 제한 — 노트가 깨지지 않게] 노트 본문·표·제목(`##`/`###`)·인용(`>`)·콜아웃은 절대 코드 블록으로 " +
    "감싸지 마세요. 특히 ```markdown, ```md, ```text로 노트 전체나 일부를 감싸는 것은 금지입니다 — 감싼 부분이 서식 없이 " +
    "원문 그대로 노출됩니다.",
  "- 코드 블록은 ```mermaid 다이어그램(과 강의에 실제로 나온 프로그램 코드)에만 쓰고, 연 블록은 내용이 끝나는 바로 다음 " +
    "줄에서 반드시 단독 줄 ``` 로 닫으세요. 닫지 않은 블록은 그 뒤의 노트 전체를 삼켜 버립니다.",
  "- 표(`|`)·제목(`#`)·인용(`>`) 줄은 줄 맨 앞에서 시작하세요 — 앞에 공백을 넣어 들여쓰지 마세요(하위 불릿의 들여쓰기는 " +
    "[불릿 계층 구조] 규칙대로 그대로 쓰세요).",
].join("\n");

// Diagrams in the lecture material (mind maps, flowcharts, hierarchies, cause
// and effect figures) were being dropped as "[도식 참조]" or flattened into a
// table. The note renderers draw ```mermaid blocks (components/MermaidDiagram.tsx,
// PDF and Notion exports too), so the model reproduces the figure as one. The
// syntax notes are what keeps generated diagrams parseable — Korean labels
// and parentheses are the usual breakers.
export const MERMAID_DIAGRAM_RULE = [
  "[도식·다이어그램은 Mermaid로 재현] 강의자료(교안·교재·슬라이드)에 마인드맵, 순서도(흐름도·절차), 위계도(분류 트리·" +
    "조직도), 인과관계나 구성요소를 보여주는 도식(예: 병 발생 3요소 삼각형 — 숙주·병원체·환경), 비율 그래프가 있으면 " +
    "'[도식 참조]'처럼 생략하거나 줄글·표로만 풀어 쓰지 마세요. 그 도식이 나오는 위치에 ```mermaid 코드 블록으로 원본의 " +
    "시각적 구조(무엇이 무엇과 어떤 방향으로 연결되는지)를 그대로 재현하세요. 다이어그램이 설명을 대신하지는 않습니다 — " +
    "다이어그램 바로 위나 아래에 그 내용을 글로도 완전하게 설명하세요.",
  "- 종류 선택: 순서도·절차·인과의 흐름 → `flowchart TD`(가로 흐름이 자연스러우면 `flowchart LR`), 마인드맵·개념의 위계 → " +
    "`mindmap`, 비율·구성비 → `pie`, 순환·삼각 관계(예: 숙주-병원체-환경) → `flowchart`에서 노드끼리 `<-->` 양방향 화살표.",
  "- 문법 규칙(어기면 다이어그램이 깨집니다): flowchart의 노드 ID는 영문·숫자(A, B1 등)로 짓고, 한글·공백·괄호·특수문자가 " +
    "들어간 라벨은 반드시 큰따옴표로 감싸세요. 예: `A[\"병원체(Pathogen)\"] --> B[\"숙주\"]`, 화살표 위 설명은 " +
    "`A -->|\"감염\"| B`. 라벨 안에는 큰따옴표, <mark>, **, $수식$, 세미콜론(;)을 쓰지 마세요.",
  "- ```mermaid 블록 안에는 다이어그램 문법 외의 마크다운 기호를 절대 쓰지 마세요. 특히 백틱(`)을 노드 뒤나 줄 끝에 붙이면 " +
    "다이어그램 전체가 깨집니다(예: `root((주제))` 뒤에 백틱 금지).",
  "- mindmap은 첫 줄 `mindmap` 다음에 `  root((주제))`를 두고, 하위 항목은 공백 2칸씩 더 들여써 한 줄에 하나씩 쓰세요. " +
    "하위 항목 글자에 괄호·콜론(:)·쉼표·더하기(+) 같은 기호가 들어가면 반드시 `id[\"글자\"]` 형태로 큰따옴표에 넣으세요. " +
    "예: `a[\"성취기준 (무엇을 배워야 하는지)\"]`, `b[\"자산: 현금, 매출채권\"]`. 따옴표 없이 `성취기준 (무엇을…)`처럼 쓰면 " +
    "괄호 앞 글자가 사라지거나 다이어그램이 깨집니다. " +
    "pie는 `pie title 제목` 다음 줄부터 `    \"항목\" : 숫자` 형식입니다.",
  "- 노드 글자가 길면(대략 12자 이상이거나 괄호로 부연 설명이 붙으면) 한 줄로 길게 쓰지 말고 `<br>`로 줄을 나누세요. " +
    "예: `A[\"성취기준<br>(무엇을 배워야/가르쳐야 하는지)\"]`. 한 줄이 길면 휴대폰 화면·PDF에서 글자가 박스 밖으로 잘립니다.",
  "- 다이어그램 하나는 노드 20개 이내로 유지하고, 그보다 크면 소주제별로 나눠 여러 개로 그리세요. 강의자료에 실제로 있는 " +
    "도식만 그리세요 — 없는 도식을 지어내지 마세요. (예외: 노트 맨 앞의 [전체 개요 마인드맵]은 자료와 무관하게 항상 넣습니다.)",
].join("\n");
