import manifest from './package.json' with { type: 'json' };

const art = [
  ' ██████╗       ███████╗ ██████╗ ██╗   ██╗ █████╗ ██████╗ ',
  '██╔═══██╗      ██╔════╝██╔═══██╗██║   ██║██╔══██╗██╔══██╗',
  '██║   ██║█████╗███████╗██║   ██║██║   ██║███████║██║  ██║',
  '██║▄▄ ██║╚════╝╚════██║██║▄▄ ██║██║   ██║██╔══██║██║  ██║',
  '╚██████╔╝      ███████║╚██████╔╝╚██████╔╝██║  ██║██████╔╝',
  ' ╚══▀▀═╝       ╚══════╝ ╚══▀▀═╝  ╚═════╝ ╚═╝  ╚═╝╚═════╝ ',
];

export function banner({ color = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR } = {}) {
  const paint = (code, text) => color ? `\x1b[${code}m${text}\x1b[0m` : text;
  return ['', ...art.map(line => paint('38;5;79', line)), '',
    paint('1', 'Before Q-day, call the Q-Squad.'),
    paint('2', `q-squad.eth · https://q-squad.vercel.app · v${manifest.version} · testnet only`), ''].join('\n');
}
