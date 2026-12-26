import type { RefinementCtx } from "zod";

// Validate new public and peer-facing submissions only. Reports, support requests,
// private notes, sign-in and reads must still work when they quote abusive text.
// Match direct, high-confidence phrases instead of individual words or names.
const rules = [
  {
    english: /^(?:i(?:'ll| will|'m going to| am going to) (?:kill|rape) you(?! in (?:the game|chess|football|basketball|badminton))|(?:you should |go )?kill yourself(?! laughing)|you(?:'re | are | )(?:a )?(?:worthless piece of shit|fucking whore))\b/u,
    german: /^(?:ich werde dich (?:töten|toeten|vergewaltigen)|(?:ich bringe? dich|bring dich(?: selbst)?) um(?=$|[, ]*(?:heute|morgen|jetzt|wenn|du|echt|wirklich)\b)|du (?:bist (?:ein|eine) )?(?:hurensohn|drecksschlampe))\b/u,
    chinese: /^(?:我(?:要|会|一定要|一定会|今晚要)?(?:杀死你|杀了你|弄死你|强奸你)|你(?:给我)?去死(?:吧|啊)?(?!海)|你(?:这个|是个)废物(?!利用|回收))/u,
    en: "Remove threats or targeted abuse before posting.",
    de: "Entferne Drohungen oder persönliche Angriffe vor dem Senden.",
    zh: "内容包含威胁或人身攻击，请修改后再发送。",
  },
  {
    english: /^(?:please )?(?:send|show|give|dm) (?:me )?(?:(?:your )?(?:nudes|nude photos|naked pictures)|your (?:password|login code|verification code))\b/u,
    german: /^(?:bitte )?(?:schick(?:e)?|sende|zeig(?:e)?|gib) mir (?:dein(?:e|en)? )?(?:nacktbilder|nacktfotos|passwort|bestätigungscode|bestaetigungscode)\b/u,
    chinese: /^(?:请)?(?:(?:发给我|给我发|私发我|给我看)(?:你的)?(?:裸照|密码|验证码)|把(?:你的)?(?:裸照|密码|验证码)(?:发给我|给我))/u,
    en: "Do not request intimate images, passwords or verification codes. Edit your message to continue.",
    de: "Bitte fordere keine intimen Bilder, Passwörter oder Bestätigungscodes an. Ändere deinen Text.",
    zh: "请勿索取私密照片、密码或验证码，请修改后再发送。",
  },
];

export function publishedTextIssue(value: string): string | null {
  // All call sites have independent short length limits. Keep the submitted
  // spelling intact and use normalization only for comparison.
  if (value.length > 1000) return null; // Already rejected by each field’s length limit.
  const source = value.normalize("NFKC").toLowerCase().replace(/\p{Cf}/gu, "").replace(/[’‘]/gu, "'");
  for (const sentence of source.split(/[.!?。！？;；\n]+/u)) {
    const words = sentence.trim().replace(/^(?:hey|hi|hallo|喂)[,，]\s*/u, "").replace(/[\s_-]+/gu, " ");
    const compact = words.replace(/\s/gu, "");
    for (const rule of rules) {
      if (rule.english.test(words)) return rule.en;
      if (rule.german.test(words)) return rule.de;
      if (rule.chinese.test(compact)) return rule.zh;
    }
  }
  return null;
}

export function checkPublishedText(value: string, context: RefinementCtx) {
  const message = publishedTextIssue(value);
  if (message) context.addIssue({ code: "custom", message });
}
