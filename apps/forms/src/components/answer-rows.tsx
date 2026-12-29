import { SummaryList, Text } from "@govtech-bb/react";
import type { ApplicantAnswerSection } from "../lib/applicant-answers";

export default function AnswerRows({
  section,
}: {
  section: ApplicantAnswerSection;
}) {
  const { fields, titleIsQuestion } = section;
  if (fields.length === 0) return <Text>No values provided</Text>;
  if (titleIsQuestion)
    return <Text className="govbb-text-break-word">{fields[0].value}</Text>;
  return (
    <SummaryList
      rows={fields.map(({ label, value }) => ({ key: label, value }))}
    />
  );
}
