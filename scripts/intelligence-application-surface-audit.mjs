const MAX_SOURCE_LENGTH = 2_000_000;

function hasAll(source, markers) {
  return markers.every((marker) => source.includes(marker));
}

/**
 * Bounded static audit of the actual application entrypoint.
 * This reports source-level wiring and explicit backend placeholders only.
 * It does not execute browser code or claim runtime/production health.
 */
export function auditApplicationSurface(source) {
  if (typeof source !== "string" || source.length === 0 || source.length > MAX_SOURCE_LENGTH) {
    return { status: "blocked", reason: "invalid_application_source", modules: {} };
  }

  const socialSection = source.includes('id="page-social"');
  const nexusSection = source.includes('id="page-nexus"');
  const aiSection = source.includes('id="page-ai"');

  const socialNavigationWired = hasAll(source, [
    '.closest(".social-tabs [data-social]")',
    "window.switchSocial(button.dataset.social)"
  ]);
  const socialAssistantWired = hasAll(source, [
    'id="assistantSendBtn"',
    "socialSendAssistantMessage()"
  ]);
  const nexusSearchPresent = hasAll(source, [
    'id="nexusSearchForm"',
    'id="nexusSearchInput"'
  ]);
  const nexusSearchBackendPending = source.includes("جستجو پس از اتصال فهرست کسب‌وکارها فعال می‌شود.");
  const nexusCategoryBackendPending = source.includes("فهرست این دسته‌بندی پس از اتصال داده‌های کسب‌وکارها نمایش داده می‌شود.");
  const aiComposerPresent = hasAll(source, [
    'id="assistantInput"',
    'id="assistantSendBtn"'
  ]);
  const aiSendHandlerWired = source.includes("if(t.id===" + '"assistantSendBtn")socialSendAssistantMessage()');

  const modules = {
    social: {
      sectionPresent: socialSection,
      navigationWired: socialNavigationWired,
      assistantComposerWired: socialAssistantWired,
      assessment: socialSection && socialNavigationWired && socialAssistantWired
        ? "static_ui_and_handler_wiring_present_runtime_unverified"
        : "incomplete_or_unverified_wiring"
    },
    nexus: {
      sectionPresent: nexusSection,
      searchControlsPresent: nexusSearchPresent,
      searchBackendPending: nexusSearchBackendPending,
      categoryBackendPending: nexusCategoryBackendPending,
      assessment: nexusSection && nexusSearchPresent && (nexusSearchBackendPending || nexusCategoryBackendPending)
        ? "ui_present_catalog_backend_not_connected"
        : nexusSection && nexusSearchPresent
          ? "search_ui_present_backend_state_requires_review"
          : "incomplete_or_unverified_wiring"
    },
    ai: {
      sectionPresent: aiSection,
      composerPresent: aiComposerPresent,
      sendHandlerWired: aiSendHandlerWired,
      assessment: aiSection && aiComposerPresent && aiSendHandlerWired
        ? "static_ui_and_handler_wiring_present_provider_runtime_unverified"
        : "incomplete_or_unverified_wiring"
    }
  };

  return {
    status: "completed",
    evidenceMode: "bounded_static_entrypoint_inspection",
    modules,
    limitations: [
      "Static source inspection does not execute browser handlers or verify API responses.",
      "A wired AI composer does not prove that an AI provider is configured or available.",
      "NEXUS catalog search and category browsing are reported as backend-pending when their explicit placeholder handlers are present."
    ]
  };
}
