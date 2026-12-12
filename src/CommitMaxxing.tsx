import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent } from "react";
import { Arrow, GitHub, Spark } from "./icons";
import { commitDay, commitTimezone, validateCommitActivity } from "./commit-activity.mjs";
import type { CommitActivity, CommitDay } from "./commit-activity.mjs";
import { shiftDate } from "./token-heatmap-utils.mjs";
import initial from "./data/commit-activity.json";
import "./commitmaxxing.css";

const monthLabel = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
const dayLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone: "UTC" });
const syncLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: commitTimezone });
const number = new Intl.NumberFormat("en-US");
const legend = ["0", "1–9", "10–49", "50–149", "150+"];
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const shifts: Record<string, number> = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 };
const publicFeed = "https://raw.githubusercontent.com/nimalp123/nimalp123/main/data/commit-activity.json";
const initialSnapshot = validateCommitActivity(initial);

function formatDay(date: string) {
  return dayLabel.format(new Date(date));
}

function formatCount(count: number) {
  return `${number.format(count)} ${count === 1 ? "commit" : "commits"}`;
}

function level(count: number) {
  if (count >= 1000) return 4;
  if (count >= 100) return 3;
  if (count >= 10) return 2;
  return count > 0 ? 1 : 0;
}

function buildCalendar(snapshot: CommitActivity, year: string) {
  const through = commitDay(new Date(snapshot.scannedAt));
  const from = year === "recent" ? shiftDate(through, -364) : `${year}-01-01`;
  const end = year === "recent" ? through : [through, `${year}-12-31`].sort()[0];
  const data = new Map(snapshot.daily.map((day) => [day.date, day]));
  const offset = new Date(from).getUTCDay();
  const months: { column: number; label: string }[] = [];
  const days: (CommitDay & { column: number; row: number })[] = [];
  let total = 0;
  let branchOnly = 0;
  let active = 0;
  for (let date = from; date <= end; date = shiftDate(date, 1)) {
    const index = days.length + offset;
    const column = Math.floor(index / 7) + 1;
    const row = index % 7 + 2;
    if (date.endsWith("-01") || (date === from && date.slice(-2) < "19")) {
      months.push({ column, label: monthLabel.format(new Date(date)) });
    }
    const commits = data.get(date)?.commits ?? 0;
    const only = data.get(date)?.branchOnly ?? 0;
    total += commits;
    branchOnly += only;
    active += Number(commits > 0);
    days.push({ date, column, row, commits, branchOnly: only });
  }
  return { months, days, total, branchOnly, active, columns: Math.ceil((days.length + offset) / 7) };
}

function ActivityCalendar({ snapshot }: { snapshot: CommitActivity }) {
  const [year, setYear] = useState("recent");
  const [selected, setSelected] = useState("");
  const [hovered, setHovered] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const calendar = useMemo(() => buildCalendar(snapshot, year), [snapshot, year]);
  const years = [...new Set([commitDay(new Date(snapshot.scannedAt)), ...snapshot.daily.map((day) => day.date)]
    .map((day) => day.slice(0, 4)))].sort().reverse();
  const pinned = calendar.days.find((day) => day.date === selected)
    ?? calendar.days.findLast((day) => day.commits > 0) ?? calendar.days.at(-1)!;
  const shown = calendar.days.find((day) => day.date === hovered) ?? pinned;

  useEffect(() => {
    if (scroll.current) scroll.current.scrollLeft = scroll.current.scrollWidth;
  }, [year]);

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, date: string) {
    const offset = shifts[event.key];
    const target = offset ? shiftDate(date, offset) : {
      Home: calendar.days[0]?.date,
      End: calendar.days.at(-1)?.date,
    }[event.key];
    if (!target) return;
    event.preventDefault();
    buttons.current.get(target)?.focus();
  }

  return (
    <section className="cm-panel" aria-labelledby="activity-title">
      <div className="cm-panel-head">
        <div>
          <h2 id="activity-title">{formatCount(calendar.total)}</h2>
          <p>{number.format(calendar.active)} active days <span>·</span> {number.format(calendar.branchOnly)} outside default branches</p>
        </div>
        <select aria-label="Activity period" value={year} onChange={(event) => {
          setYear(event.target.value);
          setSelected("");
          setHovered("");
        }}>
          <option value="recent">Last 12 months</option>
          {years.map((option) => <option value={option} key={option}>{option}</option>)}
        </select>
      </div>

      <div className="cm-chart-row">
        <div className="cm-weekdays" aria-hidden="true">{weekdays.map((day, index) =>
          <span style={{ gridRow: index + 2 }} key={day}>{index % 2 ? day : ""}</span>)}</div>
        <div className="cm-scroll" ref={scroll}>
          <div className="cm-chart" role="group" aria-label="Daily commit activity. Use the arrow keys to move between days."
            style={{ "--cm-columns": calendar.columns } as CSSProperties}
            onPointerLeave={() => setHovered("")}>
            {calendar.months.map((month) => <span className="cm-month" key={month.column} aria-hidden="true" style={{ gridColumn: month.column }}>{month.label}</span>)}
            {calendar.days.map((day) => (
              <button
                type="button"
                key={day.date}
                className={`cm-day cm-level-${level(day.commits)}`}
                style={{ gridColumn: day.column, gridRow: day.row }}
                ref={(node) => { if (node) buttons.current.set(day.date, node); else buttons.current.delete(day.date); }}
                aria-label={`${formatDay(day.date)}, ${formatCount(day.commits)}, ${number.format(day.branchOnly)} outside default branches`}
                aria-pressed={day.date === pinned.date}
                tabIndex={day.date === pinned.date ? 0 : -1}
                onPointerEnter={(event) => { if (event.pointerType !== "touch") setHovered(day.date); }}
                onClick={() => { setSelected(day.date); setHovered(""); }}
                onFocus={() => { setSelected(day.date); setHovered(""); }}
                onKeyDown={(event) => moveFocus(event, day.date)}
              />
            ))}
          </div>
        </div>
      </div>

      <div className="cm-panel-foot">
        <div className="cm-day-detail">
          <time dateTime={shown.date}>{formatDay(shown.date)}</time>
          <strong>{formatCount(shown.commits)}</strong>
          {shown.branchOnly > 0 && <span>{number.format(shown.branchOnly)} outside default branches</span>}
        </div>
        <div className="cm-legend" aria-label="Commits per day">
          {legend.map((label, index) => <span key={label}><i className={`cm-level-${index}`} aria-hidden="true" />{label}</span>)}
        </div>
      </div>
    </section>
  );
}

export default function CommitMaxxing() {
  const [snapshot, setSnapshot] = useState(initialSnapshot);

  useEffect(() => {
    const controller = new AbortController();
    fetch(publicFeed, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Activity feed unavailable");
        return response.json();
      })
      .then(validateCommitActivity)
      .then((next) => {
        if (!controller.signal.aborted) setSnapshot((current) => next.scannedAt > current.scannedAt ? next : current);
      })
      .catch(() => { /* The bundled snapshot stays visible. */ });
    return () => controller.abort();
  }, []);

  return (
    <div className="cm-page">
      <a className="skip-link" href="#commit-main">Skip to commit activity</a>
      <div className="cm-shell">
        <header className="cm-nav">
          <a href="/" className="wordmark" aria-label="Nimal — back to portfolio"><Spark /><span>NIMAL<span className="wordmark-dot">.</span></span></a>
          <a className="cm-profile" href="https://github.com/nimalp123"><GitHub size={17} /> GitHub <Arrow /></a>
        </header>
        <main id="commit-main">
          <div className="cm-intro">
            <h1>Commitmaxxing<span>.</span></h1>
            <p>My GitHub commits across every branch of my personal, organization, and collaborator repositories. Each commit SHA counts once.</p>
          </div>
          <ActivityCalendar snapshot={snapshot} />
          <div className="cm-method">
            <p>Counts commits GitHub attributes to me on current branches, by author date in Pacific time. GitHub’s profile also counts other activity, including pull requests, issues, and reviews.</p>
            <p>{snapshot.repositories} repositories scanned <span>·</span> <time dateTime={snapshot.scannedAt}>{syncLabel.format(new Date(snapshot.scannedAt))} PT</time></p>
          </div>
        </main>
      </div>
    </div>
  );
}
