import React, { useState } from "react";
import { localMinute, minuteOffset, pollLocalInstants } from "@/lib/time-polls/local-time";

// All forms share one inline error per missing endpoint. Submitting the form
// should bring it into view without announcing the same error a second time.
export function focusClockGap(form: HTMLFormElement) {
  const hint = form.querySelector<HTMLElement>("[data-clock-gap]");
  if (!hint) return false;
  hint.focus();
  return true;
}

export function RepeatedPollTime({ name, local, zone, initial, locked, onChange, prefix = "" }: {
  name: "start" | "end"; local: string; zone: string; initial?: string | null; locked?: string | null;
  onChange?: (iso: string) => void; prefix?: string;
}) {
  const times = pollLocalInstants(local, zone);
  if (local && !times.length) return <p role="alert" data-clock-gap tabIndex={-1} className="sw-error">
    {name === "start" ? "开始" : "结束"}时间 {local.replace("T", " ")} 在 {zone} 不存在，请更换时间。
  </p>;
  if (times.length < 2) return null;
  const field = prefix + name + "Instant";
  const label = (time: Date) => local.slice(11) + " " + minuteOffset(time, zone);
  const preserved = times.find(time => +time === Date.parse(locked ?? ""));
  if (preserved) return <p>
    {name === "start" ? "开始" : "结束"}时间已确定为 {label(preserved)}
    <input type="hidden" name={field} value={preserved.toISOString()} />
  </p>;
  return <label className="sw-field" key={zone + local}>
    {name === "start" ? "开始" : "结束"}时间重复出现，请选择 UTC 偏移
    <select name={field} required defaultValue={times.find(time => +time === Date.parse(initial ?? ""))?.toISOString() ?? ""}
      onChange={event => onChange?.(event.target.value)}>
      <option value="">选择时差</option>
      {times.map((time, index) => <option value={time.toISOString()} key={time.toISOString()}>
        第 {index + 1} 次 · {label(time)}
      </option>)}
    </select>
  </label>;
}

export function resolvePollTime(form: FormData, name: "start" | "end", local: string, zone: string, prefix = "") {
  const times = pollLocalInstants(local, zone);
  if (!times.length) throw new Error(`${local.replace("T", " ")} 在 ${zone} 不存在，请更换时间。`);
  if (times.length === 1) return times[0];
  const choice = times.find(time => time.toISOString() === form.get(prefix + name + "Instant"));
  if (!choice) throw new Error("请确认重复钟点对应的时差。");
  return choice;
}

type OriginalRange = { startISO: string; endISO: string };
type LocalRange = { start: string; end: string };

function exactMinute(iso?: string) {
  return iso ? new Date(Math.floor(Date.parse(iso) / 60_000) * 60_000).toISOString() : undefined;
}

// Only persisted events carry an original instant. Suggested times and smart
// drafts are new input, so an overlap always starts with no offset selected.
export function ZonedTimeRange({ zone, defaults, original, prefix = "" }: {
  zone: string; defaults: LocalRange; original?: OriginalRange; prefix?: string;
}) {
  const [values, setValues] = useState(defaults);
  return <>
    <p className="sw-muted">时区 · {zone}</p>
    <div className="sw-form-row">
      {(["start", "end"] as const).map(name => (
        <label className="sw-field" key={name}>
          <span>{name === "start" ? "开始" : "结束"}</span>
          <input required type="datetime-local" name={prefix + name} defaultValue={defaults[name]}
            onChange={event => {
              const value = event.currentTarget.value;
              setValues(current => ({ ...current, [name]: value }));
            }} />
        </label>
      ))}
    </div>
    <RepeatedPollTime name="start" zone={zone} prefix={prefix} local={values.start} initial={exactMinute(original?.startISO)} />
    <RepeatedPollTime name="end" zone={zone} prefix={prefix} local={values.end} initial={exactMinute(original?.endISO)} />
  </>;
}

export function resolveZonedRange(form: FormData, zone: string, original?: OriginalRange, prefix = "") {
  const resolve = (name: "start" | "end", previous?: string) => {
    const local = String(form.get(prefix + name) ?? "");
    const instant = resolvePollTime(form, name, local, zone, prefix).toISOString();
    // Inputs only show minutes. A rename must not truncate seconds, milliseconds
    // or switch a repeated minute to the opposite side of the transition.
    return previous && exactMinute(previous) === instant ? previous : instant;
  };
  const startAt = resolve("start", original?.startISO);
  const endAt = resolve("end", original?.endISO);
  if (Date.parse(endAt) <= Date.parse(startAt)) throw new Error("结束时间必须晚于开始时间，请核对时差。");
  return { startAt, endAt };
}

export function clockWithOffset(iso: string, zone: string) {
  const time = new Date(iso);
  return localMinute(time, zone).slice(11) + " UTC" + minuteOffset(time, zone);
}
