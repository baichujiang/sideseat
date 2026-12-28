import { WebSignup } from "@/components/web/web-signup";
import { authPage, type AuthPageProps } from "../auth-page";

export default async function SignupPage(props: AuthPageProps) {
  return <WebSignup {...await authPage(props)} />;
}
