"use client";

import { useEffect, useId, useRef, useState, type InputHTMLAttributes } from "react";
import { Eye, EyeOff } from "lucide-react";
import styles from "./password-field.module.css";

type PasswordFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & {
  label: string;
  language?: "en" | "de" | "zh-CN";
};

export function PasswordField({ label, id, language, ...props }: PasswordFieldProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const [visible, setVisible] = useState(false);
  const action = language === "en" ? (visible ? "Hide " : "Show ") + label
    : language === "de" ? label + (visible ? " ausblenden" : " anzeigen")
      : (visible ? "隐藏" : "显示") + label;
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const form = input.current?.form;
    const hide = () => setVisible(false);
    form?.addEventListener("reset", hide);
    return () => form?.removeEventListener("reset", hide);
  }, []);

  return (
    <div className="sw-field">
      <label htmlFor={inputId}>{label}</label>
      <div className={styles.control}>
        <input {...props} ref={input} className={[styles.input, props.className].filter(Boolean).join(" ")} id={inputId} type={visible ? "text" : "password"} />
        <button
          type="button"
          className={styles.toggle}
          aria-label={action}
          aria-controls={inputId}
          aria-pressed={visible}
          title={action}
          disabled={props.disabled}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
        </button>
      </div>
    </div>
  );
}
