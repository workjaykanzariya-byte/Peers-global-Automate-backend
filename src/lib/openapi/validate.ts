import { OPENAPI_SPEC } from "./spec";

function validateOpenApi(): void {
  if (!OPENAPI_SPEC.openapi.startsWith("3.1")) {
    throw new Error("OpenAPI version must be 3.1.x");
  }
  const pathKeys = Object.keys(OPENAPI_SPEC.paths);
  if (pathKeys.length === 0) {
    throw new Error("OpenAPI spec must define at least one path");
  }
  console.log(
    `OpenAPI ${OPENAPI_SPEC.openapi} validated: ${pathKeys.length} paths documented.`
  );
}

validateOpenApi();
