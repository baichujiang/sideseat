import React from "react";
import { formatInTimeZone } from "date-fns-tz";
import { pollLocalInstants } from "@/lib/time-polls/local-time";

export function RepeatedPollTime({ name, local, zone, initial, locked, onChange }: {
  name: "start" | "end"; local: string; zone: string; initial?: string | null; locked?: string | null;
  onChange?: (iso: string) => void;
}) {
  const times = pollLocalInstants(local, zone);
  if (times.length < 2) return null;
  const preserved = times.find(time => +time === Date.parse(locked ?? ""));
  if (preserved) return <p>
    {name === "start" ? "开始" : "结束"}时间已确定为 {formatInTimeZone(preserved, zone, "HH:mm XXX")}
    <input type="hidden" name={name + "Instant"} value={preserved.toISOString()} />
  </p>;
  return <label className="sw-stack" key={zone + local}>
    {name === "start" ? "开始" : "结束"}时间遇到冬令时切换，请确认具体时刻
    <select name={name + "Instant"} required defaultValue={times.find(time => +time === Date.parse(initial ?? ""))?.toISOString() ?? ""}
      onChange={event => onChange?.(event.target.value)}>
      <option value="">选择时差</option>
      {times.map((time, index) => <option value={time.toISOString()} key={time.toISOString()}>
        第 {index + 1} 次 · {formatInTimeZone(time, zone, "HH:mm XXX")}
      </option>)}
    </select>
  </label>;
}

export function resolvePollTime(form: FormData, name: "start" | "end", local: string, zone: string) {
  const times = pollLocalInstants(local, zone);
  if (!times.length) throw new Error(`${local.replace("T", " ")} 在 ${zone} 不存在，请更换时间。`);
  if (times.length === 1) return times[0];
  const choice = times.find(time => time.toISOString() === form.get(name + "Instant"));
  if (!choice) throw new Error("请确认重复钟点对应的时差。");
  return choice;
}
