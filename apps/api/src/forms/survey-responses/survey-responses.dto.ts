import { ApiProperty, PickType } from "@nestjs/swagger";
import { IsBoolean, IsNotEmpty, IsOptional, IsString } from "class-validator";
import { CreateSubmissionDto } from "../submissions/dto";

export class StartSurveyResponseDto {
  @ApiProperty({
    description:
      "What the feedback is about: a form ID, or a tool's ID as `tool:<id>`",
    example: "tool:severance-calculator",
  })
  @IsString()
  @IsNotEmpty()
  service!: string;

  @ApiProperty({
    description: "One of the survey's answers to its first question",
    example: "satisfied",
  })
  @IsString()
  @IsNotEmpty()
  answer!: string;

  @ApiProperty({
    description: "Marks a team test, so the counts can leave it out",
    required: false,
  })
  @IsOptional()
  @IsBoolean()
  test?: boolean;
}

export class CompleteSurveyResponseDto extends PickType(CreateSubmissionDto, [
  "values",
]) {
  @ApiProperty({ description: "The token the first answer was given" })
  @IsString()
  @IsNotEmpty()
  completionToken!: string;
}

export class StartedSurveyResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ description: "Needed to send the rest of the answers" })
  completionToken!: string;
}

export class CompletedSurveyResponseDto {
  @ApiProperty()
  id!: string;
}
