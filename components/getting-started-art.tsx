import type { CSSProperties } from "react";

/*
 * Les illustrations de la page « Premiers pas » : du SVG animé en CSS pur (voir les classes ob-* et gs-* de globals.css), uniquement dans
 * les couleurs du thème (bleu DocDoc, gris des filets, vert pour ce qui est validé). Chacune est décorative : le texte de la carte dit déjà
 * la même chose, mais elles portent un nom pour les lecteurs d'écran.
 */

const CLOUD = "M19.35 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.91 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z";
const FOLDER = "M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z";
const ARCHIVE = "M20.54 5.23l-1.39-1.68C18.88 3.21 18.47 3 18 3H6c-.47 0-.88.21-1.16.55L3.46 5.23C3.17 5.57 3 6.02 3 6.5V19c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V6.5c0-.48-.17-.93-.46-1.27zM12 17.5L6.5 12H10v-2h4v2h3.5L12 17.5zM5.12 5l.81-1h12l.94 1H5.12z";
const SHIELD = "M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z";

const fly = (dx: number, dy: number, seconds = 0) => ({ "--gs-dx": `${dx}px`, "--gs-dy": `${dy}px`, "--gs-delay": `${seconds}s` }) as CSSProperties;

/** Un petit fichier : une feuille blanche à contour bleu, trois lignes. */
function Doc({ x, y, className = "", style }: Readonly<{ x: number; y: number; className?: string; style?: CSSProperties }>) {
  return (
    <g className={className} style={style}>
      <rect x={x} y={y} width="20" height="26" rx="3" className="fill-white stroke-brand" strokeWidth="1.5" />
      <path d={`M${x + 4} ${y + 8}h12M${x + 4} ${y + 13}h12M${x + 4} ${y + 18}h7`} className="stroke-brand/60" strokeWidth="1.5" strokeLinecap="round" />
    </g>
  );
}

/** Une personne : un rond blanc, une tête et des épaules bleues. Elle « pop » à son arrivée. */
function Person({ x, y, wait }: Readonly<{ x: number; y: number; wait: string }>) {
  return (
    <g className="ob-pop" style={{ animationDelay: wait }}>
      <circle cx={x} cy={y} r="15" className="fill-white stroke-brand" strokeWidth="1.5" />
      <circle cx={x} cy={y - 4} r="5" className="fill-brand" />
      <path d={`M${x - 9} ${y + 10}c1-6 4-8 9-8s8 2 9 8`} className="fill-brand" />
    </g>
  );
}

function Frame({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <svg viewBox="0 0 240 150" className="h-full w-full" role="img" aria-label={label}>
      {children}
    </svg>
  );
}

/** L'accueil : un nuage qui flotte, des fichiers qui y tombent, un dossier et un bouclier validé. */
export function ArtHero() {
  return (
    <Frame label="Un nuage dans lequel tombent des fichiers, un dossier et un bouclier de sécurité">
      <ellipse cx="120" cy="140" rx="74" ry="5" className="fill-brand/10" />
      <Doc x={98} y={6} className="ob-drop" style={{ animationDelay: "0s" }} />
      <Doc x={124} y={0} className="ob-drop" style={{ animationDelay: "0.9s" }} />
      <Doc x={150} y={8} className="ob-drop" style={{ animationDelay: "1.8s" }} />
      <g className="ob-float">
        <g transform="translate(58 28) scale(5)">
          <path d={CLOUD} className="fill-white stroke-brand" strokeWidth="0.45" />
        </g>
        <path d="M96 102c8 6 40 6 48 0" className="stroke-brand/40" strokeWidth="2" strokeLinecap="round" fill="none" />
      </g>
      <g transform="translate(12 92) scale(2.3)">
        <path d={FOLDER} className="fill-white stroke-brand" strokeWidth="0.7" />
      </g>
      <g transform="translate(180 88) scale(2.4)">
        <circle cx="12" cy="12" r="10" className="ob-pulse fill-ok/30" />
        <path d={SHIELD} className="fill-white stroke-ok" strokeWidth="1" />
        <path d="M8 12l3 3 5-6" pathLength={1} className="ob-draw stroke-ok" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </Frame>
  );
}

/** Ranger : un fichier glisse jusqu'à son dossier, en suivant le pointillé. */
export function ArtFolders() {
  return (
    <Frame label="Un fichier glisse jusqu'à un dossier">
      <g transform="translate(24 20) scale(1.6)">
        <path d={FOLDER} className="fill-brand-soft stroke-brand/50" strokeWidth="0.8" />
      </g>
      <g transform="translate(20 92) scale(1.6)">
        <path d={FOLDER} className="fill-brand-soft stroke-brand/50" strokeWidth="0.8" />
      </g>
      <g transform="translate(148 52) scale(3.6)">
        <path d={FOLDER} className="fill-white stroke-brand" strokeWidth="0.55" />
      </g>
      <path d="M86 64C110 64 120 76 144 88" className="gs-flow stroke-brand/50" strokeWidth="2" strokeLinecap="round" fill="none" />
      <Doc x={64} y={46} className="gs-fly" style={fly(96, 30)} />
      <circle cx="190" cy="104" r="8" className="ob-pulse fill-brand/30" />
    </Frame>
  );
}

/** Qui voit quoi : un fichier privé (cadenas), puis des personnes choisies qui apparaissent. */
export function ArtVisibility() {
  return (
    <Frame label="Un fichier privé avec un cadenas, puis des personnes choisies qui y ont accès">
      <path d="M108 70L52 40M132 70L188 40M120 108V118" pathLength={1} className="ob-draw stroke-brand/45" strokeWidth="2" strokeLinecap="round" fill="none" />
      <rect x="98" y="38" width="44" height="58" rx="5" className="fill-white stroke-brand" strokeWidth="2" />
      <path d="M106 54h28M106 64h28M106 74h16" className="stroke-brand/60" strokeWidth="2" strokeLinecap="round" />
      <g transform="translate(120 96)">
        <circle r="13" className="ob-pulse fill-brand/30" />
        <circle r="11" className="fill-brand" />
        <rect x="-5" y="-2" width="10" height="8" rx="1.5" className="fill-white" />
        <path d="M-3 -2v-3a3 3 0 0 1 6 0v3" className="stroke-white" strokeWidth="1.6" fill="none" strokeLinecap="round" />
      </g>
      <Person x={44} y={36} wait="0.5s" />
      <Person x={196} y={36} wait="0.9s" />
      <Person x={120} y={132} wait="1.3s" />
    </Frame>
  );
}

/** Entre organisations : un fichier voyage d'un immeuble à l'autre, avec une durée limitée (l'horloge). */
export function ArtExternal() {
  const windows = [0, 1, 2].flatMap((row) => [0, 1].map((col) => ({ row, col })));
  return (
    <Frame label="Un fichier voyage d'une organisation à une autre, avec une horloge qui limite la durée">
      {[22, 166].map((x) => (
        <g key={x}>
          <rect x={x} y="58" width="52" height="68" rx="4" className="fill-white stroke-brand" strokeWidth="2" />
          {windows.map(({ row, col }) => (
            <rect key={`${row}-${col}`} x={x + 9 + col * 22} y={68 + row * 17} width="12" height="9" rx="1.5" className="fill-brand-soft" />
          ))}
        </g>
      ))}
      <path d="M78 92H162" className="gs-flow stroke-brand/55" strokeWidth="2.5" strokeLinecap="round" fill="none" />
      <Doc x={86} y={78} className="gs-fly" style={fly(52, 0)} />
      <g>
        <circle cx="120" cy="36" r="15" className="fill-white stroke-brand" strokeWidth="2" />
        <circle cx="120" cy="36" r="15" className="ob-pulse fill-brand/20" />
        <path d="M120 36V28" className="stroke-brand" strokeWidth="2" strokeLinecap="round" />
        <g className="gs-spin" style={{ transformOrigin: "120px 36px" }}>
          <path d="M120 36l8 4" className="stroke-brand" strokeWidth="2" strokeLinecap="round" />
        </g>
      </g>
    </Frame>
  );
}

/** Archives : des fichiers tombent dans la boîte, la jauge de l'archive se remplit. */
export function ArtArchive() {
  return (
    <Frame label="Des fichiers tombent dans une boîte d'archive et la jauge se remplit">
      <Doc x={98} y={2} className="ob-drop" style={{ animationDelay: "0s" }} />
      <Doc x={126} y={-2} className="ob-drop" style={{ animationDelay: "0.9s" }} />
      <g transform="translate(72 44) scale(4.2)">
        <path d={ARCHIVE} className="fill-white stroke-brand" strokeWidth="0.5" />
      </g>
      <rect x="50" y="136" width="140" height="7" rx="3.5" className="fill-hover" />
      <rect x="50" y="136" width="140" height="7" rx="3.5" className="ob-fill fill-brand" style={{ "--ob-fill": 0.4 } as CSSProperties} />
    </Frame>
  );
}

/** Retrouver : une loupe parcourt une liste de fichiers, une ligne ressort. */
export function ArtSearch() {
  return (
    <Frame label="Une loupe parcourt une liste de fichiers">
      {[0, 1, 2, 3].map((row) => (
        <g key={row}>
          <rect x="36" y={22 + row * 24} width="168" height="20" rx="5" className={row === 2 ? "fill-brand-soft stroke-brand" : "fill-white stroke-line"} strokeWidth="1.5" />
          <rect x="44" y={27 + row * 24} width="9" height="10" rx="1.5" className="fill-brand/50" />
          <path d={`M60 ${32 + row * 24}h${row % 2 ? 70 : 96}`} className="stroke-ink-2/40" strokeWidth="2.5" strokeLinecap="round" />
        </g>
      ))}
      <g className="gs-scan">
        <g transform="translate(150 12)">
          <circle cx="0" cy="0" r="12" className="fill-white/60 stroke-brand" strokeWidth="3" />
          <path d="M9 9l12 12" className="stroke-brand" strokeWidth="4" strokeLinecap="round" />
        </g>
      </g>
    </Frame>
  );
}

/** Sécurité : un bouclier validé et un code à six chiffres qui s'écrit. */
export function ArtSecurity() {
  return (
    <Frame label="Un bouclier validé et un code à six chiffres">
      <g transform="translate(57.6 6) scale(5.2)">
        <circle cx="12" cy="12" r="8" className="ob-pulse fill-ok/25" />
        <path d={SHIELD} className="fill-white stroke-brand" strokeWidth="0.55" />
        <path d="M8 12l3 3 5-6" pathLength={1} className="ob-draw stroke-ok" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <g key={index} className="ob-pop" style={{ animationDelay: `${0.5 + index * 0.15}s` }}>
          <rect x={44 + index * 26} y="116" width="20" height="24" rx="4" className="fill-white stroke-brand" strokeWidth="1.5" />
          <circle cx={54 + index * 26} cy="128" r="3" className="fill-brand" />
        </g>
      ))}
    </Frame>
  );
}
