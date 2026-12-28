import { pageLanguage, PublicPage, type PublicPageProps, type PublicCopy, type Language } from "./public-page";

const copy: Record<Language, PublicCopy> = {
  en: {
    title: "SideSeat support",
    summary: "For private support, open Me → Settings → Send feedback or email us. Include the app version and what happened. Leave out passwords, verification codes, payment details and private links.",
    sections: [
      {
        title: "I can’t use my recovery email",
        paragraphs: ["If you never verified a recovery address or can no longer access it, check whether you’re still signed in on another device. If so, open your account settings and verify an address you control. Otherwise contact support. A nickname, school or payment screenshot alone cannot establish ownership or authorize an email change."],
      },
      {
        title: "I paid but still see Free",
        paragraphs: [
          "Use the Apple Account and the SideSeat account you used to subscribe. On iPhone, open Me → Membership → Restore purchases, then check the expiry date. On the web, sign in with the same SideSeat account and reload the page.",
          "If a purchase is pending, wait for Apple to confirm it. Don’t buy again. If access is still missing, tell us the approximate purchase date and the message you saw.",
        ],
      },
      {
        title: "Manage SideSeat Plus",
        paragraphs: [
          "Plus renews monthly until cancelled. To stop renewal, open Me → Membership → Manage subscription or go to iPhone Settings → your name → Subscriptions → SideSeat. You can use the remaining paid period after cancelling.",
          "Pausing weekly drafts, deleting the app or deleting your SideSeat account does not cancel your Apple subscription. Apple handles refund requests.",
        ],
        links: [["Cancel a subscription", "https://support.apple.com/en-us/118428"], ["Request a refund", "https://reportaproblem.apple.com/"]],
      },
      {
        title: "Plan next week",
        paragraphs: [
          "After publishing a plan that another person accepts, open it in Plans and select Plan again next week. With Plus you can turn on weekly drafts, skip a week, pause or stop. Create the new plan and share its new link yourself. Past replies do not carry over.",
          "You can always start a plan manually for free. Guests can reply in a browser. Selecting availability is separate from accepting the final invitation.",
        ],
      },
      {
        title: "Recover a guest reply",
        paragraphs: ["Open the original invitation in the same browser, or use your personal recovery link. Keep it private. A display name alone cannot restore access. The organizer can help with older replies that haven’t been claimed."],
      },
      {
        title: "Report a problem or delete an account",
        paragraphs: [
          "Use Report or Block in a conversation. For help with abusive content or account access, contact us above. Do not send private conversations or recovery links.",
          "To delete your account, open Me → Settings → Delete account, read the warning and confirm with your username. Deletion is permanent. Cancel your Apple subscription separately before deleting.",
        ],
      },
    ],
  },
  de: {
    title: "Hilfe zu SideSeat",
    summary: "Schreib unserem Support vertraulich per E-Mail oder über Ich → Einstellungen → Feedback senden. Nenne die App-Version und beschreibe kurz das Problem. Sende keine Passwörter, Bestätigungscodes, Zahlungsdaten oder privaten Links.",
    sections: [
      {
        title: "Ich habe keinen Zugriff auf meine E-Mail-Adresse zur Wiederherstellung",
        paragraphs: ["Falls du noch keine Adresse bestätigt hast oder keinen Zugriff mehr hast, prüfe, ob du auf einem anderen Gerät angemeldet bist. Bestätige dort in den Kontoeinstellungen eine erreichbare Adresse. Andernfalls wende dich an den Support. Ein Spitzname, eine Hochschule oder ein Zahlungsbeleg allein reicht für eine Änderung der Adresse nicht aus."],
      },
      {
        title: "Ich habe bezahlt, sehe aber noch die kostenlose Version",
        paragraphs: [
          "Melde dich mit demselben Apple Account und demselben SideSeat-Konto an wie beim Kauf. Wähle auf dem iPhone Ich → Mitgliedschaft → Käufe wiederherstellen. Prüfe danach das Ablaufdatum. Im Browser lädst du die Seite mit demselben SideSeat-Konto neu.",
          "Wenn die Zahlung aussteht, warte auf die Bestätigung von Apple. Schließe kein zweites Abo ab. Fehlt der Zugriff weiterhin, nenne uns das ungefähre Kaufdatum und die angezeigte Meldung.",
        ],
      },
      {
        title: "SideSeat Plus verwalten",
        paragraphs: [
          "Das Abo verlängert sich monatlich, bis du es kündigst. Wähle Ich → Mitgliedschaft → Abo verwalten oder gehe auf dem iPhone zu Einstellungen → dein Name → Abonnements → SideSeat. Nach der Kündigung kannst du Plus bis zum Ende der bezahlten Laufzeit nutzen.",
          "Wenn du Wochenentwürfe pausierst, die App entfernst oder dein SideSeat-Konto löschst, läuft das Abo bei Apple weiter. Erstattungen beantragst du bei Apple.",
        ],
        links: [["Abo kündigen", "https://support.apple.com/de-de/118428"], ["Erstattung beantragen", "https://reportaproblem.apple.com/"]],
      },
      {
        title: "Nächste Woche wieder planen",
        paragraphs: [
          "Öffne unter Pläne einen von dir veröffentlichten Plan mit mindestens einer weiteren Zusage. Wähle „Nächste Woche wiederholen“, um die Vorschau zu sehen. Mit Plus kannst du wöchentliche Entwürfe aktivieren, eine Woche auslassen, pausieren oder die Serie beenden. Erst wenn du einen neuen Plan erstellst, erhältst du einen neuen Link zum Teilen. Frühere Zusagen werden nicht übernommen.",
          "Du kannst jederzeit kostenlos von Hand planen. Gäste antworten direkt im Browser. Wer seine Verfügbarkeit einträgt, hat noch nicht zugesagt.",
        ],
      },
      {
        title: "Als Gast wieder auf eine Antwort zugreifen",
        paragraphs: ["Öffne die Einladung im ursprünglichen Browser oder nutze deinen persönlichen Wiederherstellungslink. Behalte ihn für dich. Dein Anzeigename allein genügt nicht. Bei älteren, noch nicht zugeordneten Antworten kann die organisierende Person helfen."],
      },
      {
        title: "Probleme melden oder Konto löschen",
        paragraphs: [
          "Wähle im Chat Melden oder Blockieren. Bei Belästigung oder Anmeldeproblemen erreichst du uns über den Kontakt oben. Schicke keine privaten Chats oder Wiederherstellungslinks.",
          "Gehe zu Ich → Einstellungen → Konto löschen. Lies den Hinweis und bestätige mit deinem Benutzernamen. Das Löschen ist endgültig. Kündige dein Abo vorher separat bei Apple.",
        ],
      },
    ],
  },
  "zh-CN": {
    title: "SideSeat 帮助与支持",
    summary: "账号或账单问题请私下联系支持。可以发邮件或打开「我 → 设置 → 发送反馈」。请写明应用版本和具体情况。请勿发送密码、验证码、付款资料或私人链接。",
    sections: [
      {
        title: "没绑定找回邮箱，或邮箱已无法使用",
        paragraphs: ["请先检查其他设备是否仍登录。如果可以进入账号设置，请验证一个你能收信的邮箱。否则请联系支持团队。仅凭昵称、学校或付款截图无法确认账号归属，支持团队不能据此换绑邮箱。"],
      },
      {
        title: "扣款后仍显示免费会员",
        paragraphs: [
          "确认你使用了购买时的 Apple 账户和 SideSeat 账号。在 iPhone 上打开「我 → 会员 → 恢复购买」，然后核对到期时间。网页端请登录同一个 SideSeat 账号并刷新页面。",
          "如果购买仍在等待确认，请等待 Apple 处理，避免重复订阅。仍未开通时，请告诉我们大致购买日期和看到的提示。",
        ],
      },
      {
        title: "管理 SideSeat Plus",
        paragraphs: [
          "Plus 每月自动续订，直到你取消。打开「我 → 会员 → 管理订阅」，或前往 iPhone「设置 → 你的姓名 → 订阅 → SideSeat」取消续订。取消后可继续使用到已付费周期结束。",
          "暂停每周草稿、卸载应用或删除 SideSeat 账号都不会取消 Apple 订阅。退款需向 Apple 申请。",
        ],
        links: [["了解如何取消订阅", "https://support.apple.com/zh-cn/118428"], ["申请退款", "https://reportaproblem.apple.com/"]],
      },
      {
        title: "下周再办同一场活动",
        paragraphs: [
          "在「计划」中打开你已发布且至少有一位朋友确认参加的活动，预览下一周的草稿。Plus 会员可以开启每周准备、跳过一周、暂停或停止。你确认创建后再分享新链接，朋友需要重新回复。",
          "手动发起计划始终免费。朋友可以直接在网页上参与。填写空闲时间后，还需要对正式邀请单独确认。",
        ],
      },
      {
        title: "找回游客回复",
        paragraphs: ["在原浏览器打开邀请，或使用自己的私人恢复链接。请妥善保管，不要转发。只凭昵称无法取回身份。对于尚未认领的旧回复，可以请发起人协助。"],
      },
      {
        title: "举报问题或删除账号",
        paragraphs: [
          "在聊天中可以举报或拉黑对方。遇到骚扰或无法登录时，也可以通过上方渠道联系我们。请勿发送私人聊天记录或恢复链接。",
          "打开「我 → 设置 → 删除账号」，阅读说明并输入用户名确认。删除后无法撤销。如果已订阅 Plus，请先单独取消 Apple 订阅。",
        ],
      },
    ],
  },
};

export async function generateMetadata(props: PublicPageProps) {
  const { title, summary } = copy[await pageLanguage(props)];
  return { title, description: summary };
}

export default async function SupportPage(props: PublicPageProps) {
  const lang = await pageLanguage(props);
  return <PublicPage path="/support" lang={lang} copy={copy[lang]} />;
}
