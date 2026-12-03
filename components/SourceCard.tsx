"use client";

// One source pin, opened from the map. A third-party title is shown only as a quoted title,
// with the place it was filed under and both of its dates.

import { REGIONS } from "@/config/app";
import { fmtDateTimeYear, safeHttpUrl } from "@/lib/format";
import { useStore } from "@/lib/store";
import type { Source } from "@/lib/types";
import styles from "./SourceCard.module.css";

const KIND_TEXT: Record<Source["kind"], string> = {
  news: "News article",
  social: "Post",
  official: "Official page",
  other: "Page",
};

export default function SourceCard() {
  const source = useStore((s) => s.selectedSource);
  const setSelectedSource = useStore((s) => s.setSelectedSource);
  if (!source) return null;

  const url = safeHttpUrl(source.url);
  const region = REGIONS.find((r) => r.key === source.region);

  return (
    <aside className={`panel ${styles.root}`} aria-label="Source">
      <header className="panel-head">
        <h2 className="panel-title">Source</h2>
        <span className="panel-tag">
          {KIND_TEXT[source.kind] ?? KIND_TEXT.other}
          {region ? `, ${region.name}` : ""}
        </span>
        <button
          type="button"
          className={`btn btn-bare btn-icon ${styles.close}`}
          aria-label="Close the source card"
          onClick={() => setSelectedSource(null)}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </button>
      </header>

      <p className={styles.title}>
        {url ? (
          <a className="link" href={url} target="_blank" rel="noopener noreferrer">
            “{source.title}”
          </a>
        ) : (
          <>“{source.title}”</>
        )}
      </p>
      <p className={styles.domain}>{source.domain}</p>

      <dl className={styles.dates}>
        <dt>Published</dt>
        <dd>{source.published_at ? fmtDateTimeYear(source.published_at) : "date not given"}</dd>
        <dt>Collected by Keenable</dt>
        <dd>{fmtDateTimeYear(source.acquired_at)}</dd>
      </dl>
    </aside>
  );
}
