import LogoMark from "./LogoMark";

type BrandProps = {
  href?: string;
  label?: string;
  inverse?: boolean;
};

export default function Brand({ href, label, inverse = false }: BrandProps) {
  const content = (
    <>
      <LogoMark className="brand-mark" inverse={inverse} aria-hidden="true" focusable="false" />
      <span>kataku.ai</span>
    </>
  );

  if (href) {
    return (
      <a className="brand" href={href} aria-label={label ?? "kataku.ai, kembali ke atas"}>
        {content}
      </a>
    );
  }

  return (
    <span className="brand" aria-label={label ?? "kataku.ai"}>
      {content}
    </span>
  );
}
