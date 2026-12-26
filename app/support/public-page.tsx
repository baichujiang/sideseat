import Image from "next/image";
import Link from "next/link";
import { cookies, headers } from "next/headers";

import { getPublicSupportEmail, getSupportMailto } from "@/lib/constants/support";
import { APP_LOCALE_COOKIE } from "@/lib/i18n/app-locale";

const languages = { en: "English", de: "Deutsch", "zh-CN": "简体中文" } as const;
export type Language = keyof typeof languages;
export type PublicPageProps = { searchParams: Promise<{ lang?: string | string[] }> };

export type PublicCopy = {
  title: string;
  summary: string;
  updated?: string;
  sections: ReadonlyArray<{
    title: string;
    paragraphs: string[];
    links?: Array<[string, string]>;
  }>;
};

function language(value: string | undefined) {
  const code = value?.toLowerCase().split("-")[0];
  return code === "de" ? "de" : code === "zh" ? "zh-CN" : code === "en" ? "en" : undefined;
}

export async function pageLanguage({ searchParams }: PublicPageProps): Promise<Language> {
  const { lang } = await searchParams;
  const explicit = language(Array.isArray(lang) ? lang[0] : lang);
  if (explicit) return explicit;
  const saved = language((await cookies()).get(APP_LOCALE_COOKIE)?.value);
  if (saved) return saved;
  const preferred = (await headers()).get("accept-language")?.split(",")[0].split(";")[0].trim();
  return language(preferred) ?? "en";
}

const labels = {
  en: { language: "Language", operator: "Service provider and privacy contact", support: "Support", privacy: "Privacy policy", terms: "Terms of use" },
  de: { language: "Sprache", operator: "Impressum und Datenschutzkontakt", support: "Hilfe", privacy: "Datenschutz", terms: "Nutzungsbedingungen" },
  "zh-CN": { language: "选择语言", operator: "服务提供者与隐私联系渠道", support: "帮助与支持", privacy: "隐私政策", terms: "使用条款" },
};

const linkStyle = "inline-flex min-h-11 items-center underline underline-offset-4 hover:text-primary";

export function PublicPage({ path, lang, copy }: { path: "/support" | "/privacy"; lang: Language; copy: PublicCopy }) {
  const text = labels[lang];
  const email = getPublicSupportEmail();
  const mailto = getSupportMailto();
  const operator = process.env.SIDESEAT_PUBLIC_OPERATOR_NAME?.trim();
  const address = process.env.SIDESEAT_PUBLIC_OPERATOR_ADDRESS?.trim();
  const details = process.env.SIDESEAT_PUBLIC_OPERATOR_DETAILS?.trim();

  return (
    <main lang={lang} className="mx-auto min-h-dvh w-full max-w-3xl px-5 pb-14 pt-5 text-foreground [overflow-wrap:anywhere] sm:px-10">
      <header className="flex flex-wrap items-center justify-between gap-x-6 border-b border-border pb-4">
        <Link href="/" className="flex min-h-11 items-center gap-2 font-semibold">
          <Image unoptimized src="/icons/brand-mark.png" width={32} height={32} alt="" className="rounded-lg" />
          SideSeat
        </Link>
        <nav aria-label={text.language} className="flex flex-wrap gap-x-4 text-sm">
          {Object.entries(languages).map(([code, label]) => (
            <Link key={code} href={{ pathname: path, query: { lang: code } }} hrefLang={code} lang={code}
              aria-current={lang === code ? "page" : undefined}
              className={lang === code ? linkStyle + " font-semibold" : "inline-flex min-h-11 items-center text-muted-foreground hover:underline"}>
              {label}
            </Link>
          ))}
        </nav>
      </header>
      <h1 className="mt-8 text-3xl font-semibold tracking-tight">{copy.title}</h1>
      {copy.updated && <p className="mt-2 text-sm text-muted-foreground">{copy.updated}</p>}
      <p className="mt-4 text-base leading-7">{copy.summary}</p>
      <section id="contact" className="my-6 rounded-2xl border border-border bg-card px-5 py-4">
        <h2 className="font-semibold">{text.operator}</h2>
        {operator && <p className="mt-2">{operator}</p>}
        {address && <p className="whitespace-pre-line">{address}</p>}
        {details && <p className="mt-2 whitespace-pre-line">{details}</p>}
        {email && mailto && <a className={linkStyle} href={mailto}>{email}</a>}
        <div className="flex flex-wrap gap-x-5 text-sm">
          {path === "/support" ?
            <Link className={linkStyle} href={{ pathname: "/privacy", query: { lang } }}>{text.privacy}</Link> :
            <Link className={linkStyle} href={{ pathname: "/support", query: { lang } }}>{text.support}</Link>}
          <a className={linkStyle} href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/">{text.terms}</a>
        </div>
      </section>
      {copy.sections.map(section => (
        <section key={section.title} className="space-y-3 border-b border-border py-5 last:border-0">
          <h2 className="text-xl font-semibold tracking-tight">{section.title}</h2>
          {section.paragraphs.map(paragraph => <p key={paragraph} className="text-[15px] leading-7">{paragraph}</p>)}
          {section.links && <div className="flex flex-wrap gap-x-5">
            {section.links.map(([label, url]) => <a key={url} className={linkStyle} href={url}>{label}</a>)}
          </div>}
        </section>
      ))}
    </main>
  );
}
