import { computed, onBeforeUnmount, onMounted, ref, type Ref } from "vue";

export interface CitationPopoverEntry {
  key: string;
  domId: string;
  html: string;
}

export interface CitationPopoverState {
  entries: CitationPopoverEntry[];
  left: number;
  top: number;
}

export function useCitationPopover(containerRef: Ref<HTMLElement | null>) {
  const popover = ref<CitationPopoverState | null>(null);
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let highlightedEl: HTMLElement | null = null;
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;

  const popoverStyle = computed(() =>
    popover.value
      ? {
          left: `${popover.value.left}px`,
          top: `${popover.value.top}px`,
        }
      : undefined,
  );

  function cancelHide() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  }

  function scheduleHide() {
    cancelHide();
    hideTimer = setTimeout(() => {
      popover.value = null;
    }, 160);
  }

  function clearHighlight() {
    if (highlightTimer) {
      clearTimeout(highlightTimer);
      highlightTimer = null;
    }
    if (highlightedEl) {
      highlightedEl.classList.remove("is-citation-target");
      highlightedEl = null;
    }
  }

  function scrollToAnchorTarget(href: string): boolean {
    if (!href.startsWith("#")) return false;
    const targetId = href.slice(1);
    const root = containerRef.value;
    if (!root) return false;
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(targetId)
        : targetId.replace(/["\\]/g, "\\$&");
    const dest = root.querySelector<HTMLElement>(`[id="${escaped}"]`);
    if (!dest) return false;
    popover.value = null;
    clearHighlight();
    dest.classList.add("is-citation-target");
    highlightedEl = dest;
    highlightTimer = setTimeout(clearHighlight, 2200);
    if (typeof dest.scrollIntoView === "function") {
      dest.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    if (
      typeof window !== "undefined" &&
      window.location.hash !== href &&
      typeof history !== "undefined"
    ) {
      history.replaceState(null, "", href);
    }
    return true;
  }

  function lookupReferenceEntries(keysAttr: string): CitationPopoverEntry[] {
    const root = containerRef.value;
    if (!root) return [];
    const keys = keysAttr
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean);
    if (keys.length === 0) return [];
    const items = [...root.querySelectorAll<HTMLElement>(".reference-item")];
    const entries: CitationPopoverEntry[] = [];
    for (const key of keys) {
      const match = items.find((el) => el.getAttribute("data-cite-key") === key);
      const body = match?.querySelector(".reference-body");
      if (match && match.id && body) {
        entries.push({ key, domId: match.id, html: body.innerHTML });
      }
    }
    return entries;
  }

  function showForLink(link: HTMLElement) {
    const keysAttr = link.getAttribute("data-cite-key");
    if (!keysAttr) return;
    const entries = lookupReferenceEntries(keysAttr);
    if (entries.length === 0) return;

    cancelHide();
    const rect = link.getBoundingClientRect();
    const vw = typeof window !== "undefined" ? window.innerWidth : 1024;
    const vh = typeof window !== "undefined" ? window.innerHeight : 768;
    const maxWidth = Math.min(440, vw - 24);
    const left = Math.max(12, Math.min(rect.left, vw - maxWidth - 12));
    const showAbove = rect.bottom + 180 > vh && rect.top > 180;
    const top = showAbove
      ? Math.max(12, rect.top - 12 - Math.min(220, entries.length * 76 + 24))
      : Math.min(vh - 100, rect.bottom + 8);
    popover.value = { entries, left, top };
  }

  function onMouseOver(event: MouseEvent) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest<HTMLElement>(".citation-link");
    if (link) showForLink(link);
  }

  function onMouseOut(event: MouseEvent) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest(".citation-link");
    if (!link) return;
    const related = event.relatedTarget;
    if (
      related instanceof Element &&
      (link.contains(related) || related.closest(".citation-popover"))
    ) {
      return;
    }
    scheduleHide();
  }

  function onFocusIn(event: FocusEvent) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const link = target.closest<HTMLElement>(".citation-link");
    if (link) showForLink(link);
  }

  function onFocusOut() {
    scheduleHide();
  }

  function onClick(event: MouseEvent) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest<HTMLAnchorElement>(
      ".citation-link, .reference-backlink",
    );
    if (!anchor) return;
    const href = anchor.getAttribute("href");
    if (!href || !href.startsWith("#")) return;
    if (scrollToAnchorTarget(href)) {
      event.preventDefault();
    }
  }

  function onPopoverEntryClick(event: MouseEvent, domId: string) {
    const target = event.target;
    if (target instanceof Element && target.closest("a")) return;
    scrollToAnchorTarget(`#${domId}`);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      popover.value = null;
    }
  }

  onMounted(() => {
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", onKeyDown);
    }
  });

  onBeforeUnmount(() => {
    cancelHide();
    clearHighlight();
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeyDown);
    }
  });

  return {
    popover,
    popoverStyle,
    cancelHide,
    scheduleHide,
    scrollToAnchorTarget,
    onMouseOver,
    onMouseOut,
    onFocusIn,
    onFocusOut,
    onClick,
    onPopoverEntryClick,
  };
}
