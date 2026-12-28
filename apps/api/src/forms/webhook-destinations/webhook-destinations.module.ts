import { Module } from "@nestjs/common";
import { FormConfigModule } from "@/forms/form-config/form-config.module";
import { FormDefinitionsModule } from "@/forms/form-definitions/form-definitions.module";
import { ProgrammeCodesAuditService } from "./programme-codes-audit.service";
import { WebhookDestinationsService } from "./webhook-destinations.service";

/**
 * Per-MDA CMS webhook destinations (#1920/#2020). Parses the
 * `MDA_WEBHOOK_DESTINATIONS` JSON secret at boot and resolves a form's
 * destination via the `form_config → mda_contact.ministry_key` link
 * (FormConfigModule). Also audits the served recipes' CaMS programme codes
 * against each ministry's CaMS (#3986), which needs the recipes
 * (FormDefinitionsModule).
 */
@Module({
  imports: [FormConfigModule, FormDefinitionsModule],
  providers: [WebhookDestinationsService, ProgrammeCodesAuditService],
  exports: [WebhookDestinationsService, ProgrammeCodesAuditService],
})
export class WebhookDestinationsModule {}
