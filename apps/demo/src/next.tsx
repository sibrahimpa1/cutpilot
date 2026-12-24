import { at } from "./client";

/* What the app uses of Next.js, for a plain static page. */

export default function Link({ href, ...rest }: React.ComponentProps<"a"> & { href: string }) {
  return <a href={at(href)} {...rest} />;
}
export const useRouter = () => ({ push: (href: string) => window.location.assign(at(href)) });
