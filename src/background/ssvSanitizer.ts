const RECORD_SEPARATOR = "\x1e";
const UNIT_SEPARATOR = "\x1f";
const NULL_MARKER = "\x03";
const ROW_TYPE = "_RowType_";

export const INU_DEPARTMENT_MAP: Record<
  string,
  { departmentName: string; collegeName: string }
> = {
  // 인문대학
  AIA1: { departmentName: "국어국문학과", collegeName: "인문대학" },
  AIB1: { departmentName: "영어영문학과", collegeName: "인문대학" },
  AIE1: { departmentName: "독어독문학과", collegeName: "인문대학" },
  AIF1: { departmentName: "불어불문학과", collegeName: "인문대학" },
  "0000793": { departmentName: "일본지역문화학과", collegeName: "인문대학" },
  AID1: { departmentName: "중어중국학과", collegeName: "인문대학" },
  // 자연과학대학
  BKA1: { departmentName: "수학과", collegeName: "자연과학대학" },
  BKB1: { departmentName: "물리학과", collegeName: "자연과학대학" },
  BKC1: { departmentName: "화학과", collegeName: "자연과학대학" },
  BLB1: { departmentName: "패션산업학과", collegeName: "자연과학대학" },
  "0000189": { departmentName: "해양학과", collegeName: "자연과학대학" },
  // 사회과학대학
  "0000144": { departmentName: "사회복지학과", collegeName: "사회과학대학" },
  "0000794": { departmentName: "미디어커뮤니케이션학과", collegeName: "사회과학대학" },
  "0000053": { departmentName: "문헌정보학과", collegeName: "사회과학대학" },
  "0000054": { departmentName: "창의인재개발학과", collegeName: "사회과학대학" },
  // 글로벌정경대학
  "0000698": { departmentName: "행정학과", collegeName: "글로벌정경대학" },
  "0000699": { departmentName: "정치외교학과", collegeName: "글로벌정경대학" },
  "0000700": { departmentName: "경제학과", collegeName: "글로벌정경대학" },
  "0000913": { departmentName: "Global Trade & Service학부", collegeName: "글로벌정경대학" },
  "0000704": { departmentName: "소비자학과", collegeName: "글로벌정경대학" },
  // 공과대학
  "0000055": { departmentName: "에너지화학공학과", collegeName: "공과대학" },
  EPB1: { departmentName: "전기공학과", collegeName: "공과대학" },
  "0000813": { departmentName: "전자공학부", collegeName: "공과대학" },
  EPC1: { departmentName: "전자공학과", collegeName: "공과대학" },
  "0000828": { departmentName: "전자공학전공", collegeName: "공과대학" },
  EPG1: { departmentName: "산업경영공학과", collegeName: "공과대학" },
  "0000076": { departmentName: "신소재공학과", collegeName: "공과대학" },
  "0000459": { departmentName: "기계공학과", collegeName: "공과대학" },
  "0000814": { departmentName: "바이오-로봇시스템공학과", collegeName: "공과대학" },
  "0000075": { departmentName: "안전공학과", collegeName: "공과대학" },
  // 정보기술대학
  "0000077": { departmentName: "컴퓨터공학부", collegeName: "정보기술대학" },
  IAB1: { departmentName: "정보통신공학과", collegeName: "정보기술대학" },
  "0000042": { departmentName: "임베디드시스템공학과", collegeName: "정보기술대학" },
  // 경영대학
  JA01: { departmentName: "경영학부", collegeName: "경영대학" },
  "0000812": { departmentName: "데이터과학과", collegeName: "경영대학" },
  "0000057": { departmentName: "세무회계학과", collegeName: "경영대학" },
  // 예술체육대학
  "0000192": { departmentName: "조형예술학부", collegeName: "예술체육대학" },
  "0000193": { departmentName: "한국화전공", collegeName: "예술체육대학" },
  "0000194": { departmentName: "서양화전공", collegeName: "예술체육대학" },
  "0000195": { departmentName: "디자인학부", collegeName: "예술체육대학" },
  "0000196": { departmentName: "공연예술학과", collegeName: "예술체육대학" },
  "0000815": { departmentName: "스포츠과학부", collegeName: "예술체육대학" },
  "0000191": { departmentName: "운동건강학부", collegeName: "예술체육대학" },
  // 사범대학
  "0000064": { departmentName: "국어교육과", collegeName: "사범대학" },
  "0000065": { departmentName: "영어교육과", collegeName: "사범대학" },
  "0000066": { departmentName: "일어교육과", collegeName: "사범대학" },
  "0000067": { departmentName: "수학교육과", collegeName: "사범대학" },
  "0000068": { departmentName: "체육교육과", collegeName: "사범대학" },
  "0000069": { departmentName: "유아교육과", collegeName: "사범대학" },
  "0000070": { departmentName: "역사교육과", collegeName: "사범대학" },
  "0000071": { departmentName: "윤리교육과", collegeName: "사범대학" },
  // 도시과학대학
  "0000073": { departmentName: "도시행정학과", collegeName: "도시과학대학" },
  "0000156": { departmentName: "건설환경공학전공", collegeName: "도시과학대학" },
  "0000157": { departmentName: "환경공학전공", collegeName: "도시과학대학" },
  "0000463": { departmentName: "도시공학과", collegeName: "도시과학대학" },
  "0000038": { departmentName: "도시건축학부", collegeName: "도시과학대학" },
  "0000160": { departmentName: "건축공학전공", collegeName: "도시과학대학" },
  "0000464": { departmentName: "도시건축학전공", collegeName: "도시과학대학" },
  // 생명과학기술대학
  "0000184": { departmentName: "생명과학전공", collegeName: "생명과학기술대학" },
  "0000185": { departmentName: "분자의생명전공", collegeName: "생명과학기술대학" },
  "0000187": { departmentName: "생명공학전공", collegeName: "생명과학기술대학" },
  "0000833": { departmentName: "나노바이오공학전공", collegeName: "생명과학기술대학" },
  // 융합자유전공 / 동북아 / 법학부
  "0000838": { departmentName: "자유전공학부", collegeName: "융합자유전공대학" },
  "0000817": { departmentName: "동북아국제통상전공", collegeName: "동북아국제통상물류학부" },
  "0000818": { departmentName: "스마트물류공학전공", collegeName: "동북아국제통상물류학부" },
  "0000832": { departmentName: "IBE전공", collegeName: "동북아국제통상물류학부" },
  "0000707": { departmentName: "법학부", collegeName: "법학부" },
};

export const SCHREG_MOD_MAP: Record<string, string> = {
  "0101": "신입학",
  "0102": "편입학",
  "0201": "일반휴학",
  "0202": "군휴학",
  "0301": "일반복학",
  "0302": "제대복학",
  "0501": "자퇴",
  "0601": "제적",
  "0701": "졸업유예",
  "0702": "수료",
  "0801": "졸업",
};

const SKIP_PREFIXES = ["ErrorCode", "ErrorMsg", "_Const_", "ConstColumnInfo"];

function firstValue(row: Record<string, string>, keys: string[]): string {
  for (const key of keys) {
    const val = row[key]?.trim();
    if (val) return val;
  }
  return "";
}

export function parseSsvRows(
  body: string,
  datasetName: string,
): Record<string, string>[] {
  if (!body || !datasetName) return [];

  const records = body.split(RECORD_SEPARATOR);
  const targetHeader = `Dataset:${datasetName}`;
  let datasetIndex = -1;

  for (let i = 0; i < records.length; i++) {
    if (records[i] === targetHeader) {
      datasetIndex = i;
      break;
    }
  }

  if (datasetIndex < 0) return [];

  const rows: Record<string, string>[] = [];
  let columnNames: string[] | null = null;
  let hasRowType = false;

  for (let i = datasetIndex + 1; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;
    if (rec.startsWith("Dataset:")) break;
    if (SKIP_PREFIXES.some((prefix) => rec.startsWith(prefix))) continue;

    if (columnNames === null) {
      const parts = rec.split(UNIT_SEPARATOR);
      const parsedCols: string[] = [];
      for (const part of parts) {
        if (!part) continue;
        parsedCols.push(part.split(":")[0]);
      }
      if (parsedCols.length > 0) {
        hasRowType = parsedCols[0] === ROW_TYPE;
        columnNames = hasRowType ? parsedCols.slice(1) : parsedCols;
        continue;
      }
    }

    if (!columnNames) continue;
    const tokens = rec.split(UNIT_SEPARATOR);
    const startIdx =
      hasRowType || tokens.length === columnNames.length + 1 ? 1 : 0;
    if (tokens.length < columnNames.length + startIdx) continue;

    const row: Record<string, string> = { [ROW_TYPE]: tokens[0] };
    for (let c = 0; c < columnNames.length; c++) {
      const rawVal = tokens[c + startIdx];
      row[columnNames[c]] =
        rawVal === NULL_MARKER || rawVal === "" || rawVal === undefined
          ? ""
          : rawVal;
    }
    rows.push(row);
  }

  return rows;
}

interface SsvEnvelope {
  ssv: string;
  commonCodes: string;
  departments: Record<string, string>;
  semesterGradesSsv?: string;
  courseGradesSsv?: string;
  creditSummarySsv?: string;
  scholarshipSsv?: string;
  graduationSsv?: string;
  yy?: string;
  tmGbn?: string;
}

function extractSsvEnvelope(rawData: unknown): SsvEnvelope | null {
  if (typeof rawData === "string") {
    const trimmed = rawData.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object") {
          return extractSsvEnvelope(parsed);
        }
      } catch {
        // SSV 문자열로 계속 처리
      }
    }
    if (rawData.includes("SSV:") || rawData.includes("Dataset:") || rawData.includes("<html")) {
      return { ssv: rawData, commonCodes: "", departments: {} };
    }
    return null;
  }

  if (rawData && typeof rawData === "object") {
    const obj = rawData as Record<string, unknown>;
    const candidate =
      obj.timetableSsv ??
      obj.ssv ??
      obj.rawSsv ??
      obj.semesterGradesSsv ??
      obj.courseGradesSsv ??
      obj.creditSummarySsv ??
      obj.scholarshipSsv ??
      obj.graduationSsv;
    if (typeof candidate === "string") {
      return {
        ssv: typeof (obj.timetableSsv ?? obj.ssv ?? obj.rawSsv) === "string"
          ? String(obj.timetableSsv ?? obj.ssv ?? obj.rawSsv)
          : candidate,
        commonCodes: typeof obj.commonCodes === "string" ? obj.commonCodes : "",
        departments:
          obj.departments && typeof obj.departments === "object"
            ? (obj.departments as Record<string, string>)
            : {},
        semesterGradesSsv: typeof obj.semesterGradesSsv === "string" ? obj.semesterGradesSsv : undefined,
        courseGradesSsv: typeof obj.courseGradesSsv === "string" ? obj.courseGradesSsv : undefined,
        creditSummarySsv: typeof obj.creditSummarySsv === "string" ? obj.creditSummarySsv : undefined,
        scholarshipSsv: typeof obj.scholarshipSsv === "string" ? obj.scholarshipSsv : undefined,
        graduationSsv: typeof obj.graduationSsv === "string" ? obj.graduationSsv : undefined,
        yy: obj.yy != null ? String(obj.yy) : undefined,
        tmGbn: obj.tmGbn != null ? String(obj.tmGbn) : undefined,
      };
    }
  }

  return null;
}

function lookupCommonCode(
  commonCodes: string,
  datasetName: string,
  codeVal: string,
): string {
  if (!commonCodes || !codeVal) return "";
  const target = codeVal.trim();
  for (const item of parseSsvRows(commonCodes, datasetName)) {
    if (item.code?.trim() === target) {
      const label = firstValue(item, [
        "chnlCdNm",
        "fullNm",
        "korCdNm",
        "codeNm",
        "remark",
      ]);
      if (label) return label;
    }
  }
  return "";
}

function formatTimetableSlots(timeInfoRaw: string): {
  time: string;
  classroom: string;
} {
  if (!timeInfoRaw || !timeInfoRaw.trim()) {
    return { time: "", classroom: "" };
  }

  const text = timeInfoRaw.trim();
  const bracketMatches = text.match(/\[([^\]]+)\]/g);
  if (!bracketMatches) {
    return { time: text, classroom: "" };
  }

  const timeParts: string[] = [];
  const roomParts: string[] = [];

  for (const match of bracketMatches) {
    const inner = match.slice(1, -1).trim();
    const colonIdx = inner.indexOf(":");
    if (colonIdx >= 0) {
      const locPart = inner.slice(0, colonIdx).trim();
      const timePart = inner.slice(colonIdx + 1).trim();
      if (timePart) timeParts.push(timePart);
      if (locPart.includes("-")) {
        const [bldg, room] = locPart.split("-", 2);
        const bldgNum = bldg.replace(/^0+/, "") || bldg;
        roomParts.push(`${bldgNum}호관 ${room}호`);
      } else if (locPart) {
        roomParts.push(locPart);
      }
    } else if (inner) {
      timeParts.push(inner);
    }
  }

  const dedupRooms = Array.from(new Set(roomParts));
  return {
    time: timeParts.join(", "),
    classroom: dedupRooms.join(", "),
  };
}

export type SanitizedPortalResult =
  | { ok: true; data: unknown }
  | { ok: false; errorCode: string; errorMessage: string };

const PII_ROW_KEYS = new Set([
  "_RowType_",
  "stuno",
  "korNm",
  "rrn",
  "resNo",
  "tel",
  "hpNo",
  "phone",
  "email",
  "addr",
]);

function formatTmGbn(tmGbn: string): string {
  switch (tmGbn.trim()) {
    case "10":
      return "1학기";
    case "20":
      return "2학기";
    case "30":
      return "여름학기";
    case "40":
      return "겨울학기";
    default:
      return tmGbn ? `${tmGbn}학기` : "";
  }
}

function parseFirstDatasetRows(ssv: string): Record<string, string>[] {
  if (!ssv) return [];
  for (const rec of ssv.split(RECORD_SEPARATOR)) {
    if (rec.startsWith("Dataset:")) {
      const dsName = rec.slice("Dataset:".length).trim();
      if (dsName) {
        const rows = parseSsvRows(ssv, dsName);
        if (rows.length > 0) return rows;
      }
    }
  }
  return [];
}

function stripRowPii(row: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(row)) {
    if (PII_ROW_KEYS.has(k)) continue;
    const trimmed = v?.trim();
    if (trimmed) clean[k] = trimmed;
  }
  return clean;
}

/**
 * Chrome Extension `executeAgentAction` 응답에서 원본 SSV 평문 PII(주민번호, 연락처, 실명, 전체 학번 등)를
 * 브라우저 내부에서 파싱·제거하고 비식별 학사 지표만 반환합니다.
 */
export function sanitizePortalActionData(
  actionId: string,
  rawData: unknown,
): SanitizedPortalResult {
  const envelope = extractSsvEnvelope(rawData);
  if (!envelope) {
    return { ok: true, data: rawData };
  }

  const {
    ssv,
    commonCodes,
    departments,
    semesterGradesSsv = "",
    courseGradesSsv = "",
    creditSummarySsv = "",
    graduationSsv = "",
    yy = "",
    tmGbn = "",
  } = envelope;
  const lowerActionId = actionId.toLowerCase();

  const isGradeAction =
    lowerActionId.includes("grade_report") ||
    lowerActionId.includes("semester_grades") ||
    lowerActionId.includes("full_academic_record");

  if (isGradeAction) {
    const hasValidSem = Boolean(semesterGradesSsv && semesterGradesSsv.includes("ErrorCode:int=0"));
    const hasValidCrs = Boolean(courseGradesSsv && courseGradesSsv.includes("ErrorCode:int=0"));
    const hasValidCredit = Boolean(creditSummarySsv && creditSummarySsv.includes("ErrorCode:int=0"));
    if (!hasValidSem && !hasValidCrs && !hasValidCredit) {
      return {
        ok: false,
        errorCode: "SESSION_EXPIRED",
        errorMessage:
          "포털 ERP 세션이 만료되었거나 성적 데이터를 불러오지 못했습니다. 다시 시도하거나 포털을 재연동해 주세요.",
      };
    }

    const semesterGrades = hasValidSem
      ? parseSsvRows(semesterGradesSsv, "DS_SCOR400V").map((r) => {
          const rYy = (r.yy || "").trim();
          const rTm = (r.tmGbn || "").trim();
          return {
            year: rYy,
            semester: rTm,
            semesterName: `${rYy}년 ${formatTmGbn(rTm)}`.trim(),
            appliedCredits: (r.aplyHp || "0").trim(),
            acquiredCredits: (r.acqHp || "0").trim(),
            averageScore: (r.avgMrks || "0.0").trim(),
            cumulativeAverageScore: (r.sumMrksAvg || "0.0").trim(),
            rank: (r.totRank || "").trim(),
          };
        })
      : [];

    const courseGrades = hasValidCrs
      ? parseSsvRows(courseGradesSsv, "DS_SCOR300V1")
          .filter((r) => Boolean((r.scNm || "").trim()))
          .map((r) => {
            const rYy = (r.yy || "").trim();
            const rTm = (r.tmGbn || "").trim();
            return {
              year: rYy,
              semester: rTm,
              semesterName: `${rYy}년 ${formatTmGbn(rTm)}`.trim(),
              courseCode: (r.scCd || "").trim(),
              courseName: (r.scNm || "").trim(),
              credits: (r.hp || "0").trim(),
              grade: (r.mrksGrdGbn || "").trim(),
              score: (r.mrks || "").replace(NULL_MARKER, "").trim(),
              isExcluded: (r.mrksDipsYn || "").trim() === "1",
            };
          })
      : [];

    const creditSummary: Record<string, string> = {};
    if (hasValidCredit) {
      let cRows = parseSsvRows(creditSummarySsv, "DS_SCOR300V2");
      if (cRows.length === 0) cRows = parseFirstDatasetRows(creditSummarySsv);
      if (cRows.length > 0) {
        const cr = cRows[0];
        creditSummary.totalCredits = firstValue(cr, ["scoTot", "hpTot", "totAcqHp"]) || "0";
        creditSummary.majorCredits = firstValue(cr, ["scoMj", "mjAcqHp"]) || "0";
        creditSummary.generalCredits = firstValue(cr, ["scoCul", "culAcqHp"]) || "0";
        for (const [k, v] of Object.entries(stripRowPii(cr))) {
          if (!(k in creditSummary)) creditSummary[k] = v;
        }
      }
    }

    const graduationRequirements =
      graduationSsv && graduationSsv.includes("ErrorCode:int=0")
        ? parseFirstDatasetRows(graduationSsv).map(stripRowPii).filter((r) => Object.keys(r).length > 0)
        : [];

    return {
      ok: true,
      data: {
        reportType: "GRADE_REPORT",
        targetYear: yy.trim(),
        targetSemester: tmGbn.trim(),
        semesterGrades,
        courseGrades,
        creditSummary,
        graduationRequirements,
      },
    };
  }

  if (lowerActionId.includes("scholarship") || lowerActionId.includes("tuition")) {
    return { ok: true, data: rawData };
  }

  if (!ssv || !ssv.includes("ErrorCode:int=0")) {
    return {
      ok: false,
      errorCode: "SESSION_EXPIRED",
      errorMessage:
        "포털 ERP 세션이 만료되었습니다. 다시 시도하거나 포털을 재연동해 주세요.",
    };
  }

  // 1. 학적 기본 정보 (DS_SREG101)
  if (ssv.includes("Dataset:DS_SREG101") || lowerActionId.includes("academic")) {
    const rows = parseSsvRows(ssv, "DS_SREG101");
    if (rows.length === 0) {
      return {
        ok: false,
        errorCode: "SESSION_EXPIRED",
        errorMessage:
          "포털 ERP 학적 데이터를 확인할 수 없습니다. 포털을 재연동한 뒤 다시 시도해 주세요.",
      };
    }

    const row = rows[0];
    const rawStudentId = (row.stuno || "").trim();
    const entryYear =
      rawStudentId.length >= 4 && /^\d{4}/.test(rawStudentId)
        ? rawStudentId.slice(0, 4)
        : "";

    const deptCode = firstValue(row, [
      "hgCd",
      "deptCd",
      "dptCd",
      "sustCd",
      "dpmjCd",
    ]);
    const deptMapped = deptCode ? INU_DEPARTMENT_MAP[deptCode] : undefined;
    const deptFromMap = deptCode ? (departments[deptCode] || "").trim() : "";

    const departmentName =
      firstValue(row, [
        "hgNm",
        "deptNm",
        "dptNm",
        "sustNm",
        "dpmjNm",
        "dpmjKorNm",
        "deptKorNm",
      ]) ||
      deptFromMap ||
      deptMapped?.departmentName ||
      "";
    const collegeName =
      (row.colgNm || "").trim() || deptMapped?.collegeName || "";

    const rawStatus = (row.schregStGbn || "").trim();
    const modGbn = (row.flSchregModGbn || "").trim();

    let enrollmentStatus = lookupCommonCode(
      commonCodes || ssv,
      "DS_SCHREG_ST_GBN",
      rawStatus,
    );
    if (!enrollmentStatus) {
      if (rawStatus === "10" || rawStatus === "1") enrollmentStatus = "재학";
      else if (rawStatus === "20" || rawStatus === "2") enrollmentStatus = "휴학";
      else if (rawStatus === "30" || rawStatus === "3") enrollmentStatus = "졸업";
      else if (rawStatus === "70") {
        enrollmentStatus =
          modGbn === "0701" || modGbn === "07" ? "졸업유예" : "수료";
      } else {
        enrollmentStatus = rawStatus;
      }
    }

    const latestEnrollmentChange =
      lookupCommonCode(commonCodes || ssv, "DS_SCHREG_MOD_GBN", modGbn) ||
      SCHREG_MOD_MAP[modGbn] ||
      modGbn;

    const semCnt = (row.mrksCptnTmCnt || "").trim();
    const completedSemesterCount = semCnt ? `${semCnt}학기` : "";

    return {
      ok: true,
      data: {
        entryYear,
        departmentCode: deptCode,
        departmentName,
        collegeName,
        enrollmentStatus,
        latestEnrollmentChange,
        completedSemesterCount,
        completedSemesterName: (row.cptnTmNm || "").trim(),
        acquiredCredits: (row.acqHp || "").trim(),
        gradeAverage: (row.mrksAvg || "").trim(),
        advisorProfessorName: firstValue(row, [
          "profNm",
          "profName",
          "profKorNm",
          "advProfNm",
          "advisorNm",
          "tutProfNm",
        ]),
      },
    };
  }

  // 2. 수강 시간표 (DS_LIST) — 성적/장학 등 다른 배치 액션이 아닌 경우에만 실행
  if (lowerActionId.includes("timetable") || (!lowerActionId && ssv.includes("Dataset:DS_LIST"))) {
    const rows = parseSsvRows(ssv, "DS_LIST");
    const courses = rows
      .filter((row) => {
        const status = (row.delGbn || "신청").trim() || "신청";
        return (
          status !== "취소" &&
          status !== "삭제" &&
          status !== "C" &&
          status !== "Y" &&
          !status.includes("취소") &&
          !status.includes("삭제")
        );
      })
      .map((row) => {
        const courseName = (row.scNm || "").trim();
        const profName = (row.profNm || "").trim();
        const timeInfoRaw = (row.timeInfo || "").trim();
        const { time, classroom } = formatTimetableSlots(timeInfoRaw);
        return {
          courseName,
          courseCode: (row.haksuNo || "").trim(),
          credits: (row.hp || "0").trim(),
          professor: profName,
          professorName: profName,
          time: time || timeInfoRaw,
          classroom,
          timeInfoRaw,
        };
      })
      .filter((c) => Boolean(c.courseName));

    return { ok: true, data: { courses } };
  }

  return { ok: true, data: rawData };
}
