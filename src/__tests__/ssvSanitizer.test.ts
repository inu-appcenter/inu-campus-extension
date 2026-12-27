import { describe, expect, it } from "vitest";
import { sanitizePortalActionData } from "../background/ssvSanitizer";

const RS = "\x1e";
const US = "\x1f";

describe("sanitizePortalActionData", () => {
  it("strips PII (rrn, handpNo, birthDt, korNm, full stuno) from DS_SREG101 SSV", () => {
    const academicSsv = [
      "SSV:utf-8",
      "ErrorCode:int=0",
      "Dataset:DS_SREG101",
      [
        "_RowType_",
        "stuno:string(20)",
        "korNm:string(20)",
        "rrn:string(20)",
        "handpNo:string(20)",
        "birthDt:string(10)",
        "hgCd:string(10)",
        "schregStGbn:string(4)",
        "acqHp:string(10)",
        "mrksAvg:string(10)",
        "mrksCptnTmCnt:string(10)",
        "profNm:string(20)",
      ].join(US),
      [
        "N",
        "202001518",
        "홍길동",
        "010101-3123456",
        "010-1234-5678",
        "20010101",
        "0000077",
        "10",
        "112",
        "4.12",
        "7",
        "박문주",
      ].join(US),
    ].join(RS);

    const res = sanitizePortalActionData("PORTAL_GET_ACADEMIC_RECORD", {
      actionId: "PORTAL_GET_ACADEMIC_RECORD",
      ssv: academicSsv,
      commonCodes: "",
      departments: { "0000077": "컴퓨터공학부" },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const serialized = JSON.stringify(res.data);
    expect(serialized).not.toContain("홍길동");
    expect(serialized).not.toContain("202001518");
    expect(serialized).not.toContain("010101-3123456");
    expect(serialized).not.toContain("010-1234-5678");
    expect(serialized).not.toContain("20010101");
    expect(serialized).not.toContain("SSV:utf-8");

    expect(res.data).toEqual({
      entryYear: "2020",
      departmentCode: "0000077",
      departmentName: "컴퓨터공학부",
      collegeName: "정보기술대학",
      enrollmentStatus: "재학",
      latestEnrollmentChange: "",
      completedSemesterCount: "7학기",
      completedSemesterName: "",
      acquiredCredits: "112",
      gradeAverage: "4.12",
      advisorProfessorName: "박문주",
    });
  });

  it("returns SESSION_EXPIRED when HTML or non-SSV error response is received", () => {
    const res = sanitizePortalActionData("PORTAL_GET_ACADEMIC_RECORD", {
      actionId: "PORTAL_GET_ACADEMIC_RECORD",
      ssv: "<html><body>세션이 만료되었습니다</body></html>",
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.errorCode).toBe("SESSION_EXPIRED");
  });

  it("parses DS_COUR760V2 timetable SSV using profEmpNm and suupTime columns", () => {
    const timetableSsv = [
      "SSV:utf-8",
      "ErrorCode:int=0",
      "Dataset:DS_COUR760V2",
      [
        "_RowType_",
        "scNm:string(40)",
        "haksuNo:string(20)",
        "hp:string(10)",
        "profEmpNm:string(20)",
        "suupTime:string(40)",
        "delGbn:string(10)",
      ].join(US),
      ["N", "운영체제", "CSE3001", "3", "박교수", "[07-201:수(1)(2)]", "신청"].join(US),
      ["N", "철회과목", "CSE9998", "3", "최교수", "[07-102:목(3)(4)]", "취소"].join(US),
    ].join(RS);

    const res = sanitizePortalActionData("PORTAL_GET_STUDENT_TIMETABLE", {
      actionId: "PORTAL_GET_STUDENT_TIMETABLE",
      timetableSsv,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data).toEqual({
      courses: [
        {
          courseName: "운영체제",
          courseCode: "CSE3001",
          credits: "3",
          professor: "박교수",
          professorName: "박교수",
          time: "수(1)(2)",
          classroom: "7호관 201호",
          timeInfoRaw: "[07-201:수(1)(2)]",
        },
      ],
    });
  });

  it("parses DS_LIST timetable SSV and filters cancelled courses", () => {
    const timetableSsv = [
      "SSV:utf-8",
      "ErrorCode:int=0",
      "Dataset:DS_LIST",
      [
        "_RowType_",
        "scNm:string(40)",
        "haksuNo:string(20)",
        "hp:string(10)",
        "profNm:string(20)",
        "timeInfo:string(40)",
        "delGbn:string(10)",
      ].join(US),
      ["N", "자료구조", "CSE2001", "3", "김교수", "[07-304:월(1)(2)]", "신청"].join(US),
      ["N", "취소된과목", "CSE9999", "3", "이교수", "[07-101:화(3)(4)]", "취소"].join(US),
    ].join(RS);

    const res = sanitizePortalActionData("PORTAL_GET_STUDENT_TIMETABLE", {
      actionId: "PORTAL_GET_STUDENT_TIMETABLE",
      timetableSsv,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data).toEqual({
      courses: [
        {
          courseName: "자료구조",
          courseCode: "CSE2001",
          credits: "3",
          professor: "김교수",
          professorName: "김교수",
          time: "월(1)(2)",
          classroom: "7호관 304호",
          timeInfoRaw: "[07-304:월(1)(2)]",
        },
      ],
    });
  });

  it("parses PORTAL_GET_GRADE_REPORT without being hijacked by DS_LIST timetableSsv and strips PII", () => {
    const timetableSsv = [
      "SSV:utf-8",
      "ErrorCode:int=0",
      "Dataset:DS_LIST",
      ["_RowType_", "scNm:string(50)", "haksuNo:string(20)", "hp:string(10)", "profNm:string(20)", "timeInfo:string(50)", "delGbn:string(10)"].join(US),
      ["N", "자료구조", "CSE2001", "3", "김교수", "[07-304:월(1)(2)]", "신청"].join(US),
    ].join(RS);

    const semesterGradesSsv = [
      "SSV:utf-8",
      "ErrorCode:int=0",
      "Dataset:DS_SCOR400V",
      ["_RowType_", "yy:string(10)", "tmGbn:string(10)", "aplyHp:string(10)", "acqHp:string(10)", "avgMrks:string(10)", "sumMrksAvg:string(10)", "totRank:string(10)"].join(US),
      ["N", "2024", "10", "18", "18", "4.30", "4.24", "1/50"].join(US),
    ].join(RS);

    const courseGradesSsv = [
      "SSV:utf-8",
      "ErrorCode:int=0",
      "Dataset:DS_SCOR300V1",
      ["_RowType_", "yy:string(10)", "tmGbn:string(10)", "scCd:string(20)", "scNm:string(50)", "hp:string(10)", "mrksGrdGbn:string(10)", "mrks:string(10)", "mrksDipsYn:string(5)"].join(US),
      ["N", "2024", "10", "CSE3001", "운영체제", "3", "A+", "4.5", "0"].join(US),
    ].join(RS);

    const creditSummarySsv = [
      "SSV:utf-8",
      "ErrorCode:int=0",
      "Dataset:DS_SCOR300V2",
      ["_RowType_", "stuno:string(20)", "korNm:string(20)", "scoTot:string(10)", "scoMj:string(10)", "scoCul:string(10)", "scoGen:string(10)"].join(US),
      ["N", "202001518", "홍길동", "140", "72", "38", "30"].join(US),
    ].join(RS);

    const graduationSsv = [
      "SSV:utf-8",
      "ErrorCode:int=0",
      "Dataset:DS_GRDT",
      ["_RowType_", "stuno:string(20)", "grdtYn:string(10)", "engCertYn:string(10)"].join(US),
      ["N", "202001518", "Y", "N"].join(US),
    ].join(RS);

    const res = sanitizePortalActionData("PORTAL_GET_GRADE_REPORT", {
      actionId: "PORTAL_GET_GRADE_REPORT",
      yy: "2026",
      tmGbn: "20",
      ssv: timetableSsv,
      timetableSsv,
      semesterGradesSsv,
      courseGradesSsv,
      creditSummarySsv,
      graduationSsv,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const serialized = JSON.stringify(res.data);
    expect(serialized).not.toContain("202001518");
    expect(serialized).not.toContain("홍길동");
    expect(res.data).toMatchObject({
      reportType: "GRADE_REPORT",
      creditSummary: {
        totalCredits: "140",
        majorCredits: "72",
        generalCredits: "38",
        scoGen: "30",
      },
      graduationRequirements: [{ grdtYn: "Y", engCertYn: "N" }],
    });
  });

  it("succeeds for PORTAL_GET_GRADE_REPORT even when timetableSsv is empty (graduation-deferred student)", () => {
    const creditSummarySsv = [
      "SSV:utf-8",
      "ErrorCode:int=0",
      "Dataset:DS_SCOR300V2",
      ["_RowType_", "scoTot:string(10)", "scoMj:string(10)", "scoCul:string(10)"].join(US),
      ["N", "140", "72", "38"].join(US),
    ].join(RS);

    const res = sanitizePortalActionData("PORTAL_GET_GRADE_REPORT", {
      actionId: "PORTAL_GET_GRADE_REPORT",
      ssv: "",
      timetableSsv: "",
      creditSummarySsv,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data).toMatchObject({
      reportType: "GRADE_REPORT",
      creditSummary: { totalCredits: "140", majorCredits: "72", generalCredits: "38" },
    });
  });
});
