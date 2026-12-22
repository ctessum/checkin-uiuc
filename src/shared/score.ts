/** A question's score: ticked rubric points plus the adjustment, kept between 0 and the maximum. */
export function questionScore(
  max: number, rubric: { id: number; points: number }[], ticked: number[] | null, adjustment: number,
): number | null {
  if (!ticked) return null;
  const sum = rubric.filter((r) => ticked.includes(r.id)).reduce((total, r) => total + r.points, adjustment);
  return round(Math.min(max, Math.max(0, sum)));
}

/** Points have at most two decimals. This removes floating-point noise such as 0.30000000000000004. */
export const round = (n: number) => Math.round(n * 100) / 100;

export interface ExamContent {
  title: string;
  topics: {
    name: string;
    draw: number;
    points: number;
    questions: { title: string; qid: string | null; prompt: string; rubric: { description: string; points: number }[] }[];
  }[];
}

/** What still has to be fixed before an exam can open. */
export function examProblems(exam: ExamContent): string[] {
  const problems: string[] = [];
  if (!exam.topics.length) problems.push('Add at least one topic.');
  for (const topic of exam.topics) {
    const where = `Topic "${topic.name}"`;
    if (topic.questions.length < topic.draw) problems.push(`${where} draws ${topic.draw} but has only ${topic.questions.length} questions.`);
    const qids = topic.questions.flatMap((q) => q.qid ?? []);
    if (new Set(qids).size < qids.length) problems.push(`${where} has the same PrairieLearn question twice.`);
    for (const q of topic.questions) {
      const which = `${where}, question "${q.title}"`;
      if (!q.qid && !q.prompt) problems.push(`${which} needs a PrairieLearn question or a prompt.`);
      const reachable = round(q.rubric.reduce((sum, r) => sum + Math.max(0, r.points), 0));
      if (reachable < topic.points) problems.push(`${which}: the rubric adds up to ${reachable}, less than its ${topic.points} points.`);
    }
  }
  return problems;
}
