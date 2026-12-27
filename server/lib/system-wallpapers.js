'use strict';

const WALLPAPERS = Object.freeze([
  { id: 'system-galaxy', name: 'wp_galaxy', style: 'galaxy', colors: ['#050817', '#15133d', '#34205c', '#8b5cf6', '#f0abfc'] },
  { id: 'system-aurora', name: 'wp_aurora', style: 'aurora', colors: ['#061722', '#073b47', '#12605b', '#34d399', '#a7f3d0'] },
  { id: 'system-nebula', name: 'wp_nebula', style: 'nebula', colors: ['#10091d', '#32133f', '#60254d', '#e879a9', '#fda4af'] },
  { id: 'system-midnight', name: 'wp_midnight', style: 'midnight', colors: ['#07101f', '#102d4b', '#174a68', '#38bdf8', '#a5f3fc'] },
  { id: 'system-ocean', name: 'wp_ocean', style: 'ocean', colors: ['#04172b', '#06466b', '#087f8c', '#22d3ee', '#99f6e4'] },
  { id: 'system-sunset', name: 'wp_sunset', style: 'sunset', colors: ['#241333', '#74385b', '#c85c52', '#fb9a62', '#ffe0a3'] },
  { id: 'system-desert', name: 'wp_desert', style: 'desert', colors: ['#211714', '#62402f', '#a7653c', '#e5a35d', '#f9d694'] },
  { id: 'system-glacier', name: 'wp_glacier', style: 'glacier', colors: ['#061b34', '#12466a', '#337f9a', '#78c8e8', '#d8f1ff'] },
  { id: 'system-volcano', name: 'wp_volcano', style: 'volcano', colors: ['#160f20', '#48202b', '#8d3427', '#f47b35', '#ffd080'] },
  { id: 'system-dream', name: 'wp_dream', style: 'dream', colors: ['#15112d', '#35265d', '#644587', '#bb8cf2', '#ffd0e7'] }
]);

const BY_ID = new Map(WALLPAPERS.map(wallpaper => [wallpaper.id, wallpaper]));

function seededRandom(seed) {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

function stars(random, count) {
  return Array.from({ length: count }, () => {
    const x = Math.round(random() * 1080);
    const y = Math.round(random() * 1920);
    const radius = (0.7 + random() * 2.1).toFixed(1);
    const opacity = (0.28 + random() * 0.68).toFixed(2);
    return `<circle cx="${x}" cy="${y}" r="${radius}" fill="#fff" opacity="${opacity}"/>`;
  }).join('');
}

function scene(style, colors, random) {
  const [dark, mid, light, accent, accent2] = colors;
  const starfield = stars(random, 115);
  switch (style) {
    case 'galaxy':
      return starfield +
        `<g fill="none" stroke="url(#ribbon)" filter="url(#soft)" opacity=".78">
          <path d="M-120 1110C180 690 600 660 1110 890S1470 1320 900 1400 120 1240 330 960 950 800 1240 1080" stroke-width="86"/>
          <path d="M-100 1140C240 780 620 720 1080 930S1400 1270 900 1360" stroke="${accent2}" stroke-width="8" opacity=".8"/>
        </g><circle cx="738" cy="1002" r="178" fill="url(#glow1)" opacity=".62"/>`;
    case 'aurora':
      return starfield +
        `<g fill="none" stroke-linecap="round" filter="url(#soft)" opacity=".72">
          <path d="M-150 760C180 530 330 1140 620 870S960 500 1240 760" stroke="${accent}" stroke-width="120" opacity=".5"/>
          <path d="M-120 900C170 660 360 1240 660 970S1000 650 1220 900" stroke="${accent2}" stroke-width="54" opacity=".58"/>
          <path d="M-100 1040C180 820 390 1310 690 1080S1030 790 1200 1030" stroke="#e0fff5" stroke-width="12" opacity=".65"/>
        </g>`;
    case 'nebula':
      return starfield +
        `<g fill="none" filter="url(#soft)" opacity=".75">
          <path d="M120 1010C280 680 820 650 1010 920S850 1430 490 1370 80 1180 310 920 780 810 900 1030" stroke="${accent}" stroke-width="105"/>
          <path d="M160 1080C350 820 750 750 930 980S780 1300 500 1290" stroke="${accent2}" stroke-width="43" opacity=".72"/>
        </g>`;
    case 'midnight':
      return starfield +
        `<circle cx="790" cy="720" r="250" fill="url(#glow2)" opacity=".75"/>
         <circle cx="790" cy="720" r="104" fill="url(#sun)"/>
         <path d="M0 1500Q290 1320 540 1510T1080 1450V1920H0Z" fill="${dark}" opacity=".8"/>`;
    case 'ocean':
      return `<circle cx="810" cy="690" r="200" fill="url(#glow2)" opacity=".55"/>
        <circle cx="810" cy="690" r="82" fill="${accent2}" opacity=".88"/>
        <path d="M0 1180Q260 1010 530 1190T1080 1150V1920H0Z" fill="${mid}" opacity=".84"/>
        <path d="M0 1350Q250 1120 520 1360T1080 1300V1920H0Z" fill="${light}" opacity=".68"/>
        <path d="M0 1530Q300 1270 600 1540T1080 1450V1920H0Z" fill="${accent}" opacity=".56"/>
        <path d="M0 1690Q270 1470 560 1700T1080 1600V1920H0Z" fill="${dark}" opacity=".74"/>`;
    case 'sunset':
      return `<circle cx="540" cy="1030" r="270" fill="url(#sun)"/>
        <path d="M0 1220L190 1030 330 1190 520 900 735 1190 860 1050 1080 1280V1920H0Z" fill="${mid}" opacity=".7"/>
        <path d="M0 1410L230 1200 390 1350 610 1100 820 1370 990 1200 1080 1280V1920H0Z" fill="${dark}" opacity=".82"/>
        <path d="M0 1570Q250 1430 500 1580T1080 1510V1920H0Z" fill="${light}" opacity=".45"/>`;
    case 'desert':
      return `<circle cx="770" cy="810" r="205" fill="url(#sun)"/>
        <path d="M0 1250Q260 1040 560 1270T1080 1180V1920H0Z" fill="${light}" opacity=".72"/>
        <path d="M0 1470Q280 1190 620 1450T1080 1340V1920H0Z" fill="${accent}" opacity=".64"/>
        <path d="M0 1690Q300 1410 620 1640T1080 1540V1920H0Z" fill="${dark}" opacity=".82"/>`;
    case 'glacier':
      return `<circle cx="820" cy="590" r="210" fill="url(#glow2)" opacity=".58"/>
        <path d="M0 1390L180 1080 300 1240 500 760 700 1250 810 1070 1080 1450V1920H0Z" fill="${accent2}" opacity=".8"/>
        <path d="M0 1510L180 1080 300 1240 390 1020 500 1140 700 1250 810 1070 900 1240 1080 1450V1920H0Z" fill="${mid}" opacity=".72"/>
        <path d="M0 1660Q280 1470 540 1660T1080 1580V1920H0Z" fill="${dark}" opacity=".78"/>`;
    case 'volcano':
      return `<circle cx="760" cy="790" r="250" fill="url(#glow1)" opacity=".62"/>
        <path d="M0 1570L160 1350 300 1470 540 980 680 1170 790 1120 1000 1430 1080 1390V1920H0Z" fill="${dark}"/>
        <path d="M430 1200L540 980 630 1100 690 1180 790 1120 890 1300 700 1260 630 1350Z" fill="${accent}" opacity=".9"/>
        <path d="M520 1010Q650 1080 770 1030T900 1090" fill="none" stroke="${accent2}" stroke-width="18" filter="url(#soft)"/>`;
    case 'dream':
      return `<g fill="none" stroke="url(#ribbon)" opacity=".62">
        <ellipse cx="540" cy="1000" rx="450" ry="190" transform="rotate(-28 540 1000)" stroke-width="20"/>
        <ellipse cx="540" cy="1000" rx="340" ry="400" transform="rotate(38 540 1000)" stroke-width="8"/>
        <ellipse cx="540" cy="1000" rx="250" ry="520" transform="rotate(-58 540 1000)" stroke-width="5"/>
      </g>
      <circle cx="540" cy="1000" r="145" fill="url(#sun)"/>
      <circle cx="820" cy="720" r="52" fill="${accent2}" opacity=".9"/>
      <circle cx="250" cy="1300" r="26" fill="${accent}" opacity=".85"/>`;
    default:
      return '';
  }
}

function renderSystemWallpaper(id) {
  const wallpaper = BY_ID.get(id);
  if (!wallpaper) return null;
  const [dark, mid, light, accent, accent2] = wallpaper.colors;
  const random = seededRandom(id);
  const clouds = Array.from({ length: 6 }, (_, index) => {
    const x = Math.round(random() * 1080);
    const y = Math.round(240 + random() * 1450);
    const rx = Math.round(180 + random() * 260);
    const ry = Math.round(140 + random() * 280);
    return `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="url(#glow${index % 3})" opacity=".45" filter="url(#blur)"/>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">
    <defs>
      <linearGradient id="background" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${dark}"/><stop offset=".54" stop-color="${mid}"/><stop offset="1" stop-color="${light}"/></linearGradient>
      <radialGradient id="glow0"><stop stop-color="${accent}" stop-opacity=".9"/><stop offset="1" stop-color="${accent}" stop-opacity="0"/></radialGradient>
      <radialGradient id="glow1"><stop stop-color="${accent2}" stop-opacity=".8"/><stop offset="1" stop-color="${accent2}" stop-opacity="0"/></radialGradient>
      <radialGradient id="glow2"><stop stop-color="${light}" stop-opacity=".75"/><stop offset="1" stop-color="${light}" stop-opacity="0"/></radialGradient>
      <linearGradient id="ribbon" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${accent}"/><stop offset=".55" stop-color="${accent2}"/><stop offset="1" stop-color="${light}"/></linearGradient>
      <radialGradient id="sun"><stop stop-color="${accent2}"/><stop offset=".72" stop-color="${accent}"/><stop offset="1" stop-color="${accent}" stop-opacity=".1"/></radialGradient>
      <filter id="blur"><feGaussianBlur stdDeviation="78"/></filter>
      <filter id="soft"><feGaussianBlur stdDeviation="24"/></filter>
    </defs>
    <rect width="1080" height="1920" fill="url(#background)"/>
    ${clouds}
    ${scene(wallpaper.style, wallpaper.colors, random)}
    <rect width="1080" height="1920" fill="url(#background)" opacity=".08"/>
  </svg>`;
  return Buffer.from(svg);
}

function isSystemWallpaperId(id) {
  return typeof id === 'string' && BY_ID.has(id);
}

module.exports = { SYSTEM_WALLPAPERS: WALLPAPERS, isSystemWallpaperId, renderSystemWallpaper };
