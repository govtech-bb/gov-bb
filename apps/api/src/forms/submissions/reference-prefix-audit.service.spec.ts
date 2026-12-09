import { EventEmitter2, EventEmitterModule } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import { ReferencePrefixAuditService } from "./reference-prefix-audit.service";
import { FormConfigService } from "@/forms/form-config/form-config.service";
import { RecipeFileLoaderService } from "@/forms/form-definitions/recipe-file-loader.service";

/** A loader over `recipes` (form id → its mdaCode) and the form config stand-in. */
function makeDependencies(
  recipes: Record<string, string | undefined>,
  ministryKeys: Record<string, string>,
  formConfigOverride?: Partial<FormConfigService>,
) {
  const loader = {
    findAll: () => Object.keys(recipes).map((formId) => ({ formId })),
    findByFormId: ({ formId }: { formId: string }) => ({
      processors: [
        {
          type: "webhook",
          config: {
            mapping: {
              programmeCode: "X",
              ...(recipes[formId] ? { mdaCode: recipes[formId] } : {}),
            },
          },
        },
      ],
    }),
  } as unknown as RecipeFileLoaderService;

  const formConfig = {
    listMinistryKeysByForm: vi
      .fn()
      .mockResolvedValue(new Map(Object.entries(ministryKeys))),
    ...formConfigOverride,
  } as unknown as FormConfigService;

  return { loader, formConfig };
}

function makeService(
  recipes: Record<string, string | undefined>,
  ministryKeys: Record<string, string>,
  formConfigOverride?: Partial<FormConfigService>,
) {
  const { loader, formConfig } = makeDependencies(
    recipes,
    ministryKeys,
    formConfigOverride,
  );
  return new ReferencePrefixAuditService(loader, formConfig);
}

describe("ReferencePrefixAuditService", () => {
  it("records no issues when the declared MDA codes are consistent", async () => {
    const service = makeService(
      { "temp-licence": "MOH", "eho-request": "MOH", byac: "MYS" },
      { "temp-licence": "health", "eho-request": "health", byac: "youth" },
    );

    await service.onApplicationBootstrap();

    expect(service.issues).toEqual([]);
  });

  it("records an issue when one ministry's forms disagree", async () => {
    const service = makeService(
      { "temp-licence": "MOH", "eho-request": "MHO" },
      { "temp-licence": "health", "eho-request": "health" },
    );

    await service.onApplicationBootstrap();

    expect(service.issues).toHaveLength(1);
    expect(service.issues[0]).toContain("health");
  });

  it("does not throw when mda_contact cannot be read at boot", async () => {
    const service = makeService({ "temp-licence": "MOH" }, {}, {
      listMinistryKeysByForm: vi
        .fn()
        .mockRejectedValue(new Error("connection refused")),
    } as unknown as Partial<FormConfigService>);

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
    expect(service.issues).toEqual([]);
  });

  it("audits again when api v1 installs a set of recipes from api_v2", async () => {
    const recipes: Record<string, string> = {
      "temp-licence": "MOH",
      "eho-request": "MOH",
    };
    const { loader, formConfig } = makeDependencies(recipes, {
      "temp-licence": "health",
      "eho-request": "health",
    });
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        ReferencePrefixAuditService,
        { provide: RecipeFileLoaderService, useValue: loader },
        { provide: FormConfigService, useValue: formConfig },
      ],
    }).compile();
    await moduleRef.init();
    const service = moduleRef.get(ReferencePrefixAuditService);
    expect(service.issues).toEqual([]);

    // The installed set gives one of the health forms another MDA code.
    recipes["eho-request"] = "MHO";
    moduleRef.get(EventEmitter2).emit("form-recipes.installed");

    await vi.waitFor(() => expect(service.issues).toHaveLength(1));
    expect(service.issues[0]).toContain("health");
    await moduleRef.close();
  });
});
