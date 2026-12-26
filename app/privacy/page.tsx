import { pageLanguage, PublicPage, type PublicPageProps, type PublicCopy, type Language } from "../support/public-page";

const copy: Record<Language, PublicCopy> = {
  en: {
    title: "SideSeat privacy policy",
    updated: "Updated 26 December 2026",
    summary: "SideSeat helps students meet and organize activities. This policy covers the iPhone app, website and guest invitation pages. We do not sell personal data or track you across other companies’ apps or sites for advertising.",
    sections: [
      {
        title: "Your account, contacts and recommendations",
        paragraphs: [
          "We use your username, optional email or phone number and session credentials for access, verification and recovery. You choose which profile details to add, including photos, school, subjects, languages, city and contact details. If school email verification is unavailable, you may submit a redacted student or graduation document for review.",
          "We use activity intentions, timing, shared context, previous connections and your choices to suggest relevant activities and people. A recommendation is not an invitation. We store in-app contacts, messages, attachments, calendar items and reports to provide these features and respond to abuse. We process precise or approximate location when you share it in chat. We do not continuously track location.",
        ],
      },
      {
        title: "Plans, guests and private drafts",
        paragraphs: [
          "People with the invitation link can see the shared plan, including names and availability in time polls, suggestions, preferences and confirmation status. Share links only with intended participants. A response about availability does not confirm attendance.",
          "Guests can reply without an account. A plan-specific browser cookie identifies the guest and the server stores a digest of its credential. Your personal recovery link gives access to edit your reply. Keep it private. To request deletion of a guest response, contact us without forwarding that link.",
          "If you enable weekly drafts, we reuse the activity, place, time zone and times. The schedule and draft are private to the organizer. We do not copy previous participants, answers or invitations. Only a new plan you choose to share is visible to others.",
        ],
      },
      {
        title: "Plus purchases",
        paragraphs: [
          "Apple handles billing. We use a random identifier linked to your SideSeat account to verify purchases and process renewals, refunds and restores. We keep transaction and product identifiers, purchase and expiry dates, verification and revocation records, and available price, currency and storefront information. We do not receive your card number.",
          "Deleting your SideSeat account removes the associated Plus records in our active database. Apple maintains its own purchase records. Cancel renewal separately in your Apple Account before deleting your account.",
        ],
      },
      {
        title: "Smart calendar input",
        paragraphs: [
          "Voice transcription and text recognition from images run on the device when available. They do not upload recordings or images for recognition. To preview events using AI, you can authorize sending the text you review, including transcribed or recognized text, to Alibaba Cloud DashScope (Qwen). Remove private information first. Basic preview sends the text to SideSeat without forwarding it to DashScope. You can also enter events manually.",
        ],
      },
      {
        title: "Operating and improving SideSeat",
        paragraphs: [
          "We use account IDs and activity records such as sharing, confirming, using weekly drafts and purchasing to understand which features work and how often subscriptions renew. We use event data rather than chat contents for these measurements.",
          "Vercel and Neon provide hosting, file storage and database services. Resend delivers account email. If phone verification is enabled, an SMS provider such as Twilio delivers the code. Apple uses device tokens to deliver notifications you allow. When enabled, Sentry processes crash and performance diagnostics with default personal information disabled.",
          "We process data to provide the service you request, meet applicable obligations and pursue legitimate interests in safety, reliability and product improvement. Where we ask for consent, you can decline or withdraw it for future processing. Providers may process data outside your country. Contact us for the applicable locations and transfer safeguards.",
        ],
      },
      {
        title: "Storage and retention",
        paragraphs: [
          "Cookies and local storage keep you signed in, remember settings and retain unsent drafts. iPhone credentials use the Keychain. We do not use advertising cookies.",
          "We keep your account and its records while active. Shared plans remain until the organizer deletes them or their account. School documents are queued for removal after review, replacement or account deletion. Unreviewed documents enter cleanup after 30 days. We retain the verification result, school, method and timestamps. Separate product analytics events enter cleanup after 180 days.",
          "To avoid duplicate changes when you retry, we temporarily store some request results. They can include profile details, messages or a location shared in chat. The retry window lasts 24 hours. We remove expired copies during later requests and in a daily cleanup.",
          "Deleting your account also removes retry results linked to your account. A deletion confirmation, older results without an account link and other people’s own request results expire on the regular schedule.",
          "Deleting an account removes linked personal records from active systems and queues media for removal. Limited copies may remain temporarily in backups or where required for legal or security reasons.",
        ],
      },
      {
        title: "Your choices and rights",
        paragraphs: [
          "Edit your profile, manage notifications in iPhone Settings, or use Report and Block. To delete your account, go to Me → Settings → Delete account. Contact us to request access, correction, erasure, restriction or portability, or to object to processing. Where applicable, you may complain to a data protection authority.",
          "SideSeat is intended for university students. We do not knowingly collect information from children under 13. Contact us if a child has provided information.",
        ],
      },
    ],
  },
  de: {
    title: "Datenschutzerklärung für SideSeat",
    updated: "Stand 26. Dezember 2026",
    summary: "Mit SideSeat lernen Studierende einander kennen und planen Aktivitäten. Diese Hinweise gelten für die iPhone-App, die Website und Einladungsseiten für Gäste. Wir verkaufen keine personenbezogenen Daten und verfolgen dein Verhalten nicht zu Werbezwecken über fremde Apps oder Websites hinweg.",
    sections: [
      {
        title: "Konto, Kontakte und Empfehlungen",
        paragraphs: [
          "Für Anmeldung, Verifizierung und Kontowiederherstellung verwenden wir deinen Benutzernamen, gegebenenfalls deine E-Mail-Adresse oder Telefonnummer sowie Sitzungsdaten. Du bestimmst, welche Profilangaben du ergänzt, etwa Fotos, Hochschule, Studienfach, Sprachen, Stadt oder Kontaktdaten. Ist eine Bestätigung per Hochschul-E-Mail nicht möglich, kannst du eine geschwärzte Studien- oder Abschlussbescheinigung zur Prüfung einreichen.",
          "Deine Vorhaben, Zeitangaben, Gemeinsamkeiten, bisherigen Verbindungen und Entscheidungen helfen uns, passende Aktivitäten und Personen vorzuschlagen. Wir verarbeiten Kontakte innerhalb von SideSeat, Nachrichten, Anhänge, Kalendereinträge und Meldungen, um die Funktionen anzubieten und gegen Missbrauch vorzugehen. Deinen genauen oder ungefähren Standort verarbeiten wir, wenn du ihn im Chat teilst. Wir verfolgen deinen Standort nicht laufend.",
        ],
      },
      {
        title: "Einladungen, Gäste und private Entwürfe",
        paragraphs: [
          "Wer den Einladungslink hat, kann den geteilten Plan mit Anzeigenamen, Verfügbarkeiten, Vorschlägen, Präferenzen und Zusagen sehen. Gib den Link nur an die vorgesehenen Personen weiter. Eine Zeitangabe ist noch keine Zusage.",
          "Gäste können ohne Konto antworten. Ein Cookie im Browser gilt für diesen Plan. Der Server speichert einen Prüfwert für den Zugang. Mit deinem persönlichen Wiederherstellungslink lässt sich deine Antwort bearbeiten. Gib ihn nicht weiter. Wenn du eine Gastantwort löschen lassen möchtest, kontaktiere uns ohne diesen Link.",
          "Für aktivierte Wochenentwürfe übernehmen wir Aktivität, Ort, Zeitzone und Zeitfenster. Nur die organisierende Person sieht die Vorlage und den Entwurf. Frühere Teilnehmer, Antworten und Einladungen werden nicht übernommen. Ein neuer Plan wird erst durch das Teilen für andere sichtbar.",
        ],
      },
      {
        title: "Käufe von SideSeat Plus",
        paragraphs: [
          "Apple rechnet dein Abo ab. Eine zufällige Kennung ordnet den Kauf deinem SideSeat-Konto zu. Wir verwenden sie zur Prüfung von Käufen, Verlängerungen, Erstattungen und Wiederherstellungen. Dazu speichern wir Transaktions- und Produktkennungen, Kauf-, Ablauf-, Prüf- und Widerrufsdaten sowie verfügbare Angaben zu Preis, Währung und Store-Region. Deine Kartennummer erhalten wir nicht.",
          "Beim Löschen des SideSeat-Kontos löschen wir die zugehörigen Plus-Daten aus der aktiven Datenbank. Apple verwaltet eigene Kaufdaten. Kündige das Abo vor dem Löschen separat über deinen Apple Account.",
        ],
      },
      {
        title: "Intelligente Kalendereingabe",
        paragraphs: [
          "Sprach- und Texterkennung aus Bildern laufen auf dem Gerät, sofern verfügbar. Für die Erkennung werden keine Audioaufnahmen oder Bilder hochgeladen. Für eine KI-Terminvorschau kannst du den geprüften Text einschließlich erkannter oder diktierter Inhalte an Alibaba Cloud DashScope (Qwen) senden lassen. Entferne vorher private Angaben. Bei der einfachen Vorschau verarbeitet SideSeat den Text ohne Weitergabe an DashScope. Du kannst Termine auch von Hand eintragen.",
        ],
      },
      {
        title: "Betrieb und Verbesserung",
        paragraphs: [
          "Anhand von Kontokennungen und Vorgängen wie Teilen, Zusagen, Nutzung der Wochenentwürfe und Käufen prüfen wir, welche Funktionen genutzt werden und wie oft Abos verlängert werden. Für diese Auswertung nutzen wir Ereignisdaten und keine Chatinhalte.",
          "Vercel und Neon stellen Hosting, Dateispeicher und Datenbanken bereit. Resend versendet E-Mails zum Konto. Bei aktivierter Telefonverifizierung sendet ein SMS-Anbieter wie Twilio den Code. Apple nutzt Gerätetoken für erlaubte Mitteilungen. Sofern aktiviert, verarbeitet Sentry Absturz- und Leistungsdaten. Die standardmäßige Übermittlung persönlicher Angaben ist deaktiviert.",
          "Wir verarbeiten Daten zur Vertragserfüllung, zur Erfüllung rechtlicher Pflichten sowie im berechtigten Interesse an Sicherheit, Zuverlässigkeit und Produktverbesserung. Wenn wir um Einwilligung bitten, kannst du ablehnen oder sie für die Zukunft widerrufen. Anbieter können Daten außerhalb deines Landes verarbeiten. Informationen zu Verarbeitungsorten und Schutzmaßnahmen erhältst du über den Kontakt oben.",
        ],
      },
      {
        title: "Speicherung und Löschung",
        paragraphs: [
          "Cookies und lokaler Speicher sichern die Anmeldung, Einstellungen und noch nicht gesendete Entwürfe. Auf dem iPhone liegen Zugangsdaten im Schlüsselbund. Wir setzen keine Werbe-Cookies ein.",
          "Kontodaten speichern wir während der Kontonutzung. Geteilte Pläne bleiben erhalten, bis die organisierende Person den Plan oder ihr Konto löscht. Hochschulnachweise werden nach Prüfung, Ersatz oder Kontolöschung zur Löschung vorgemerkt. Ungeprüfte Nachweise werden nach 30 Tagen zur Löschung erfasst. Ergebnis, Hochschule, Methode und Zeitpunkt der Prüfung bleiben gespeichert. Separate Ereignisse der Produktanalyse werden nach 180 Tagen zur Löschung erfasst.",
          "Damit eine wiederholte Anfrage keine Änderung doppelt auslöst, speichern wir manche Ergebnisse vorübergehend. Sie können Profildaten, Nachrichten oder einen im Chat geteilten Standort enthalten. Anfragen lassen sich 24 Stunden lang wiederholen. Abgelaufene Kopien entfernen wir bei weiteren Anfragen und bei der täglichen Bereinigung.",
          "Wenn du dein Konto löschst, entfernen wir auch die ihm zugeordneten Anfrageergebnisse. Die Löschbestätigung, ältere Ergebnisse ohne Kontozuordnung und die Ergebnisse der Anfragen anderer Personen unterliegen der regulären Löschfrist.",
          "Beim Löschen des Kontos entfernen wir zugeordnete persönliche Daten aus aktiven Systemen und veranlassen die Löschung der Medien. Begrenzte Kopien können vorübergehend in Sicherungen oder aus rechtlichen Gründen und zum Schutz vor Missbrauch erhalten bleiben.",
        ],
      },
      {
        title: "Deine Rechte",
        paragraphs: [
          "Du kannst dein Profil bearbeiten, Mitteilungen auf dem iPhone verwalten und Personen melden oder blockieren. Unter Ich → Einstellungen → Konto löschen entfernst du dein Konto. Für Auskunft, Berichtigung, Löschung, Einschränkung, Datenübertragbarkeit oder Widerspruch erreichst du uns über den Kontakt oben. Du kannst dich bei einer zuständigen Datenschutzaufsichtsbehörde beschweren.",
          "SideSeat richtet sich an Studierende. Wir erheben nicht wissentlich Daten von Kindern unter 13 Jahren. Bitte melde dich, wenn ein Kind Daten übermittelt hat.",
        ],
      },
    ],
  },
  "zh-CN": {
    title: "SideSeat 隐私政策",
    updated: "更新于 2026 年 12 月 26 日",
    summary: "SideSeat 帮助大学生认识同行伙伴、安排活动。本政策适用于 iPhone 应用、网站和游客邀请页面。我们不会出售个人数据，也不会为了广告目的跨其他公司的应用或网站追踪你。",
    sections: [
      {
        title: "账号、联系人和推荐",
        paragraphs: [
          "我们使用用户名、选填的邮箱或手机号和会话凭证来完成登录、认证和账号找回。你可以选择填写照片、学校、专业、语言、城市和联系方式等资料。无法通过学校邮箱认证时，你可以自愿提交已遮挡无关信息的在读或毕业证明供审核。",
          "我们根据活动意愿、时间、共同背景、此前的互动关系和你的选择推荐合适的活动与伙伴。为了提供相关功能和处理滥用行为，我们会保存应用内联系人、消息、附件、日程和举报记录。你在聊天中主动分享位置时，我们会处理你发送的精确或大致位置。我们不会持续追踪位置。",
        ],
      },
      {
        title: "共享计划、游客和私人草稿",
        paragraphs: [
          "持有邀请链接的人可以查看共享计划中的昵称、空闲时间、提议、偏好和确认状态。请只把链接发给你想邀请的人。填写空闲时间不代表确认参加。",
          "游客无需注册即可回复。浏览器使用仅适用于该计划的 Cookie 识别身份，服务器保存凭证摘要。个人恢复链接可以用来修改回复，请勿转发。如需删除游客回复，请联系我们，不要附上恢复链接。",
          "开启每周草稿后，我们沿用活动、地点、时区和候选时间。只有发起人能看到每周设置和草稿。不会沿用上一场的名单、回复或邀请。新计划需要你主动分享，其他人才能看到。",
        ],
      },
      {
        title: "Plus 订阅与付款",
        paragraphs: [
          "Apple 负责收款。我们用与 SideSeat 账号关联的随机标识核验购买、处理续订、退款和恢复购买。我们保存交易与商品标识、购买和到期日期、验证和撤销记录，以及 Apple 提供的价格、币种和商店地区信息。我们不会收到银行卡号。",
          "删除 SideSeat 账号后，活跃数据库中的关联 Plus 记录将一并删除。Apple 单独管理购买记录。删除账号前，请先在 Apple 账户中取消续订。",
        ],
      },
      {
        title: "智能日历输入",
        paragraphs: [
          "在支持的设备上，语音转写和图片文字识别在本机完成。识别过程不会上传音频或图片。使用 AI 预览日程时，你可以授权将核对过的文字，包括语音转写或图片识别得到的文字，发送给阿里云 DashScope（通义千问）。请先移除隐私信息。选择基础预览时，文字只提交给 SideSeat 处理，不转发给 DashScope。你也可以手动添加日程。",
        ],
      },
      {
        title: "服务运行和改进",
        paragraphs: [
          "我们使用账号标识和分享、确认、使用每周草稿、购买等记录，了解各项功能的使用情况及订阅续费情况。统计使用事件数据，不读取聊天正文。",
          "Vercel 和 Neon 提供托管、文件存储和数据库服务。Resend 发送账号相关邮件。启用手机验证时，Twilio 等短信服务商负责发送验证码。Apple 使用设备令牌投递你允许的通知。启用 Sentry 时，我们会使用其崩溃和性能诊断服务，并关闭默认个人身份信息上传。",
          "我们处理数据是为了提供你请求的服务、履行适用义务，以及维护安全、可靠性和改进产品的正当利益。需要你同意的处理可以拒绝，也可以撤回同意以停止后续处理。服务商可能在你所在国家或地区以外处理数据。如需了解处理地点和跨境保护措施，请联系我们。",
        ],
      },
      {
        title: "存储与保留时间",
        paragraphs: [
          "网页使用 Cookie 和本地存储保持登录、记住偏好并保存未发送的草稿。iPhone 通过钥匙串保存登录凭证。我们不使用广告 Cookie。",
          "账号有效期间，我们会保留相关记录。共享计划会保留到发起人删除计划或其账号。学校认证材料在审核、替换或删除账号后进入清理流程，未审核的材料在上传 30 天后进入清理流程。我们保留认证结果、学校、方式和时间。单独记录的产品分析事件在 180 天后进入清理流程。",
          "为避免重试导致重复操作，我们会临时保存部分请求的结果，其中可能包含个人资料、消息或在聊天中分享的位置。重试期限为 24 小时。结果到期后，我们会在后续请求和每日清理时移除这些副本。",
          "删除账号时，我们也会删除与该账号关联的请求结果。删号确认、没有账号关联的旧版请求结果，以及其他人自己发起请求的结果，仍按上述期限清理。",
          "账号删除后，我们会从活跃系统中移除关联个人记录并安排清理媒体文件。部分副本可能因备份、适用法律或安全需要临时保留。",
        ],
      },
      {
        title: "你的选择和权利",
        paragraphs: [
          "你可以修改资料、管理 iPhone 通知权限、举报或拉黑他人。打开「我 → 设置 → 删除账号」可删除账号。你可以联系我们申请访问、更正、删除、限制处理、转移数据或反对处理。适用时，你也可以向数据保护监管机构投诉。",
          "SideSeat 面向大学生。我们不会故意收集未满 13 岁儿童的个人信息。如果你认为儿童提交了个人信息，请联系我们。",
        ],
      },
    ],
  },
};

export async function generateMetadata(props: PublicPageProps) {
  const { title, summary } = copy[await pageLanguage(props)];
  return { title, description: summary };
}

export default async function PrivacyPage(props: PublicPageProps) {
  const lang = await pageLanguage(props);
  return <PublicPage path="/privacy" lang={lang} copy={copy[lang]} />;
}
