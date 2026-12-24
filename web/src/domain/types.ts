// 学旅领域类型：前端（UI）、存储层、领域逻辑共用的契约。
// 这个文件由 Claude 维护；领域逻辑（Codex 移植）不要改这里的已有字段，需要新增时在汇报里提出。
//
// 本地优先：每位同学的数据（培养方案、修读记录、选的教学班）只存在自己浏览器的 IndexedDB 里，
// 全部计算在浏览器里完成。培养方案不再内置，而是导入时从同学自己的教务「培养方案执行计划」生成。

/** 五大类用固定代码；认不出的分组用 `other:<分组名>`。 */
export type CategoryCode =
  | "general_education"
  | "major_platform"
  | "professional_education"
  | "quality_education"
  | "practice_education"
  | `other:${string}`;

/** required = 必修；elective = 选修；interdisciplinary = 经法管融通（只在大类平台下） */
export type RequirementType = "required" | "elective" | "interdisciplinary";

/** 课程性质。跨专业 = 别的专业的专业课（学分计入通识选修）。 */
export type Nature = "必修" | "选修" | "跨专业" | "经法管融通";

export type Status = "未修读" | "计划修读" | "正在修读" | "已修读" | "未通过";

export const STATUSES: readonly Status[] = ["未修读", "计划修读", "正在修读", "已修读", "未通过"];

/** 学期序号 1–8（大一上 = 1）。null = 待安排。 */
export type Term = number;

export interface Course {
  code: string;
  name: string;
  category: CategoryCode;
  nature: Nature;
  credits: number;
  /** 培养方案建议的开课学期原文：'1'、'5-7'（范围）、'A' 或 null（不限） */
  offeredTerm: string | null;
  /** 开课表里的所属模块（自选课才有），如「大类平台（经法管融通）」 */
  subcategory: string | null;
  prerequisiteCode: string | null;
  /** 经法管融通课程的学分归属：'经法管融通' = 计入经法管融通要求；其余（默认）计入大类平台选修。
   *  由同学自己选，存在 PlanState.interdisciplinary 里，itemsOf 生成 PlanItem 时填进来。 */
  creditCountTo: string | null;
  /** false = 自选课程（不在培养方案里） */
  inProgram: boolean;
}

/** 培养方案原文里选修下面的板块，如通识选修的「读懂中国与“五史”教育 ≥2」。 */
export interface RequirementModule {
  name: string;
  /** 原文写的最低学分（≥2 → 2），没写为 null。目前学校各板块互相打通，只做展示、不强制；以后要强制时再用。 */
  min: number | null;
}

export interface Requirement {
  category: CategoryCode;
  type: RequirementType;
  /** 显示名：必修 / 选修 / 经法管融通，或 other 分组的原名 */
  name: string;
  credits: number;
  /** 原文列出的板块（只有选修可能有）；课程按 Course.subcategory 归到板块 */
  modules?: RequirementModule[];
}

/** 一位同学自己的培养方案（导入时从教务执行计划生成）。 */
export interface Program {
  /** 如「金融学（数字金融） 2024 级」 */
  name: string;
  enrollmentYear: number;
  categoryNames: Record<CategoryCode, string>;
  /** 显示顺序：五大类按固定顺序在前，other 按教务里出现的顺序在后 */
  categoryOrder: CategoryCode[];
  requirements: Requirement[];
  courses: Record<string, Course>;
  /** 培养方案原文的总学分（如 160）；没读到原文时没有这一项 */
  totalCredits?: number;
}

export interface Calendar {
  enrollmentYear: number;
  /** 当前学期 1–8 */
  currentTerm: Term;
}

/** 之前没通过的一次修读（后来重修了，或者就停在这一次）。只在时间线上显示，不计学分。 */
export interface FailedAttempt {
  term: Term;
  /** 读不到分数时为 null（界面显示「不合格」） */
  score: number | null;
}

export interface PlanItem {
  course: Course;
  term: Term | null;
  status: Status;
  score: number | null;
  /** 这门课在 term 之前没通过的几次，按学期升序；没有就是 undefined 或空数组 */
  failed?: FailedAttempt[];
  /** 按课表算已修、还没读到成绩（界面写「成绩待确认」） */
  scorePending?: boolean;
}

/** 存储里每门课的学期、状态、成绩（覆盖培养方案的默认安排）。 */
export interface ItemRecord {
  term: Term | null;
  status: Status;
  score: number | null;
  /** 之前没通过的几次（教务导入写入；移动课程时保留）。旧数据没有这一项。 */
  failed?: FailedAttempt[];
  /** 按课表算已修、还没读到成绩。旧数据没有这一项。 */
  scorePending?: boolean;
}

export interface Profile {
  enrollmentYear: number;
  major: string;
  /** 行政班，如「数金2401班」；学期课表优先选本班的教学班 */
  className: string | null;
}

/** 自动排课的偏好，八个学期共用。 */
export interface ArrangeWishes {
  /** 不要早八（第 1 节开始的课） */
  noEarly: boolean;
  /** 不要晚课（第 10 节及以后） */
  noEvening: boolean;
  /** 想空出来的星期，1–7 */
  freeDays: number[];
  /** 想上哪位老师的班：{ 课程号: 老师姓名 } */
  teachers: Record<string, string>;
  /** 体育专项上哪个项目，如「男篮」。空字符串 = 不限；没有这一项 = 跟着另一个学期选的班走 */
  sport?: string;
}

/** 存在 IndexedDB 里的全部个人数据（一位同学一份）。 */
export interface PlanState {
  schema: 1;
  profile: Profile;
  program: Program;
  /** 有记录的课按记录；没有记录的方案课按默认安排（见 plan.itemsOf） */
  records: Record<string, ItemRecord>;
  /** 培养方案以外的课程（inProgram = false） */
  custom: Record<string, Course>;
  /** 学分归属选成「经法管融通」的经法管课程号；其余经法管课默认计入大类平台选修。旧数据没有这一项。 */
  interdisciplinary?: string[];
  /** 删掉的自选课（软删除，撤销时放回来） */
  removed: string[];
  /** 每学期选定的教学班：{ '5': { 课程号: 课序号 } }。某学期的键存在 = 设置过（区分「没选」和「选完又清空」） */
  sections: Record<string, Record<string, string>>;
  /** 排课偏好。没设置过或旧数据没有这一项。 */
  wishes?: ArrangeWishes;
  /** 教务里最近一次体育专项上的是哪个班（导入时记下），用来认出上的是什么项目 */
  sportClass?: { term: Term; code: string; seq: string };
  /** 最近一次导入的时间（ISO 字符串） */
  importedAt: string;
  /** 最近一次导入之前的整份数据（撤销导入用；第一次导入时为 null） */
  importBackup: Omit<PlanState, "importBackup"> | null;
}

/** 移动 / 记录 / 加课 / 删课不合规则时抛出；message 是给同学看的中文。 */
export class MoveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoveError";
  }
}
