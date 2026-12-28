import { PrismaClient } from "@prisma/client";
import { recoveryMigrationDate, recoveryWindow } from "../lib/auth/recovery-transition";

// No account arguments, writes or support override. Operators guide the
// owner through the same proof checks as any other sign-in.
const paths = {
  "signed-in": "请用户保持登录。若记得当前密码，在账号设置中自行输入密码并验证长期邮箱。密码和验证码不交给支持人员。若忘记密码，检查是否仍能访问已验证的找回邮箱。",
  "verified-inbox": "请用户自行使用忘记密码入口，在官方页面输入发给已验证找回邮箱的验证码并设置新密码。不要确认账号存在，也不要索取邮件、链接或验证码。无法完成验证时转入 no-proof。",
  "no-proof": "保留仍可用的会话。不得重置密码、换绑邮箱、撤销会话或确认账号存在。旧校邮、昵称、学校和付款截图不能授权操作。提供私下支持渠道，按无法核验结案。",
};

async function main() {
  const [command, branch, ...extra] = process.argv.slice(2);
  if (command === "triage" && Object.hasOwn(paths, branch) && !extra.length) {
    console.log(paths[branch as keyof typeof paths]);
    return;
  }
  if (command !== "summary" || branch !== undefined) {
    console.error("tsx scripts/recovery-transition.ts summary | triage signed-in|verified-inbox|no-proof");
    process.exitCode = 2;
    return;
  }
  const db = new PrismaClient({ log: [] });
  try {
    const policy = await recoveryWindow(() => recoveryMigrationDate(db));
    if (!("start" in policy)) {
      console.log(JSON.stringify(policy));
      if (policy.phase !== "disabled") process.exitCode = 1;
      return;
    }
    // User.createdAt is timestamp without time zone in UTC. Count one
    // snapshot of the complete cohort. Never fetch individual accounts.
    const [counts] = await db.$queryRaw<{ total: number; verified: number }[]>`
      SELECT COUNT(*)::integer AS total,
        COUNT(*) FILTER (WHERE "recoveryEmail" IS NOT NULL AND "recoveryEmailVerifiedAt" IS NOT NULL)::integer AS verified
      FROM "User" WHERE NOT "isGuest"
        AND "createdAt" < (${policy.start}::timestamptz AT TIME ZONE 'UTC')`;
    console.log(JSON.stringify({ ...policy, ...counts, unbound: counts.total - counts.verified }));
  } finally { await db.$disconnect(); }
}

main().catch(() => {
  console.error("无法读取汇总。请值守人检查只读连接与权限。");
  process.exitCode = 1;
});
