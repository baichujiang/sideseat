import { MePage } from "@/components/web/me";
import { authPage, type AuthPageProps } from "../../auth-page";

export default async function Page(props: AuthPageProps) {
  const { language } = await authPage(props);
  return <MePage language={language} />;
}
