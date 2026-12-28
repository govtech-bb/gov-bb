import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Employee } from "../modules/auth";
import {
  FormNotFound,
  type FormMaintenance,
} from "../services/form-maintenance";
import { SCHEMAS } from "./contracts";
import { storageFailed } from "./responses";

/** A form's maintenance flag (#4036). It inherits the editor scope's employee, Origin and no-store checks. */
export const editorFormRoutes: FastifyPluginAsyncZod<{
  maintenance: FormMaintenance;
  actor: (request: FastifyRequest) => Employee;
}> = async (editor, { maintenance, actor }) => {
  editor.route({
    method: "GET",
    url: "/forms/:formId",
    schema: SCHEMAS.getForm,
    handler: async (request, reply) => {
      const { formId } = request.params;
      const found = await maintenance.status(formId);
      if (!found.ok)
        return reply.status(500).send(storageFailed(request.log, found.error));
      return (
        found.value ??
        reply.status(404).send({
          error: "not_found",
          message: new FormNotFound(formId).message,
        })
      );
    },
  });
  editor.route({
    method: "PUT",
    url: "/forms/:formId/maintenance",
    schema: SCHEMAS.setFormMaintenance,
    handler: async (request, reply) => {
      const set = await maintenance.set(
        request.params.formId,
        request.body.under_maintenance,
        actor(request),
      );
      if (set.ok) return set.value;
      switch (set.error._tag) {
        case "PermissionDenied":
          return reply
            .status(403)
            .send({ error: "forbidden", message: set.error.message });
        case "FormNotFound":
          return reply
            .status(404)
            .send({ error: "not_found", message: set.error.message });
        case "ContentStoreUnavailable":
          return reply.status(500).send(storageFailed(request.log, set.error));
        default: {
          const unexpected: never = set.error;
          throw unexpected;
        }
      }
    },
  });
};
