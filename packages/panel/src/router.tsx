import { useEffect, useState } from "react";

export function navigate(to: string) {
  history.pushState(null, "", to);
  window.dispatchEvent(new Event("loro:nav"));
}

export function usePath(): string {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const f = () => setPath(location.pathname);
    window.addEventListener("popstate", f);
    window.addEventListener("loro:nav", f);
    return () => {
      window.removeEventListener("popstate", f);
      window.removeEventListener("loro:nav", f);
    };
  }, []);
  return path;
}

export function Link(props: { to: string; className?: string; children: React.ReactNode; onClick?: () => void }) {
  return (
    <a
      href={props.to}
      className={props.className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        props.onClick?.();
        navigate(props.to);
      }}
    >
      {props.children}
    </a>
  );
}
