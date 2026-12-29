import { Module } from "@nestjs/common";
import { FormDefinitionsModule } from "../form-definitions/form-definitions.module";
import { SubmissionsModule } from "../submissions/submissions.module";
import { SurveyResponsesController } from "./survey-responses.controller";
import { SurveyResponsesService } from "./survey-responses.service";

@Module({
  imports: [FormDefinitionsModule, SubmissionsModule],
  controllers: [SurveyResponsesController],
  providers: [SurveyResponsesService],
})
export class SurveyResponsesModule {}
