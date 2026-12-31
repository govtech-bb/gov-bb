import { Module } from "@nestjs/common";
import { FormDefinitionsModule } from "./form-definitions/form-definitions.module";
import { SubmissionsModule } from "./submissions/submissions.module";
import { SurveyResponsesModule } from "./survey-responses/survey-responses.module";
import { FormDraftsModule } from "./form-drafts/form-drafts.module";
import { FormDisabledOverridesModule } from "./form-disabled-overrides/form-disabled-overrides.module";

@Module({
  imports: [
    FormDefinitionsModule,
    SubmissionsModule,
    SurveyResponsesModule,
    FormDraftsModule,
    FormDisabledOverridesModule,
  ],
  exports: [
    FormDefinitionsModule,
    SubmissionsModule,
    FormDraftsModule,
    FormDisabledOverridesModule,
  ],
})
export class FormsModule {}
