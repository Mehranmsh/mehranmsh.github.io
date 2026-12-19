const STRING = Object.freeze({ type: "string" });

/**
 * Return the strict JSON Schema requested from Workers AI for bounded patch
 * generation. The downstream diff validator remains authoritative.
 */
export function buildPatchGenerationResponseSchema({ multiFile = false } = {}) {
  if (multiFile) {
    return {
      type: "object",
      properties: {
        summary: STRING,
        files: {
          type: "array",
          items: {
            type: "object",
            properties: {
              targetPath: STRING,
              diff: STRING
            },
            required: ["targetPath", "diff"],
            additionalProperties: false
          }
        }
      },
      required: ["summary", "files"],
      additionalProperties: false
    };
  }
  return {
    type: "object",
    properties: {
      summary: STRING,
      diff: STRING
    },
    required: ["summary", "diff"],
    additionalProperties: false
  };
}


/** Strict response shape for a create-only source file proposal. */
export function buildCreateFileResponseSchema() {
  return {
    type: "object",
    properties: {
      summary: STRING,
      content: STRING
    },
    required: ["summary", "content"],
    additionalProperties: false
  };
}
