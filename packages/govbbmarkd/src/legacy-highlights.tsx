import type { ReactNode } from "react";
import { Heading } from "@govtech-bb/react";

/** `::::highlights`, and highlights HTML not yet rewritten: teal cards, two to a row on wider screens. */
export function Highlights({ children }: { children: ReactNode }) {
  return (
    <ul className="grid list-none grid-cols-1 gap-s p-0 sm:grid-cols-2">
      {children}
    </ul>
  );
}

/** `:::highlight{title="…"}`, and highlight HTML not yet rewritten: a title over its text. */
export function Highlight({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="flex flex-col gap-xxs bg-teal-10 p-s">
      <Heading as="h4" size="h3">
        {title}
      </Heading>
      {children}
    </li>
  );
}
