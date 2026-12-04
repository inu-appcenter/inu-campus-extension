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
});
