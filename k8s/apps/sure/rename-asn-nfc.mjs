import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { Writable } from 'node:stream';

const genericNames = new Set([
  'Mobile payment / NFC NFC NL (VPay), the Netherlands',
  'Mobile payment / NFC NFC EU (VPay), Europe',
  'Card not present payment NL (VISA), the Netherlands',
  'Card not present payment EU (VISA), Europe',
  'POS Card Refund POS (Vpay)',
]);
const searches = ['Mobile payment / NFC', 'Card not present payment', 'POS Card Refund'];
const processorPrefix = /^(CCV|BCK|C&M|SumUp|TMC|Zettle_|PayPal_|Mollie|Mol|SQ)\s*\*\s*/i;

async function readConfig() {
  const fields = [
    ['SURE_BASE_URL', 'Sure base URL (e.g. https://app.sure.am)'],
    ['SURE_API_TOKEN', 'Sure API key (hidden)'],
    ['SURE_ASN_ACCOUNT_ID', 'ASN Checking account ID'],
  ];

  const config = Object.fromEntries(
    fields.map(([key]) => [key, process.env[key]?.trim()])
  );
  const missing = fields.filter(([key]) => !config[key]);
  if (!missing.length) return config;

  if (!stdin.isTTY) {
    throw new Error(`Set ${missing.map(([key]) => key).join(', ')} in the environment.`);
  }

  let hideInput = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!hideInput) stdout.write(chunk);
      callback();
    },
  });
  const prompt = createInterface({ input: stdin, output, terminal: true });

  try {
    for (const [key, label] of missing) {
      hideInput = key === 'SURE_API_TOKEN';
      const question = `${label}: `;
    
      if (hideInput) stdout.write(question);
      config[key] = (await prompt.question(hideInput ? '' : question)).trim();
      if (hideInput) stdout.write('\n');
      hideInput = false;
    
      if (!config[key]) throw new Error(`${key} is required.`);
    }
  } finally {
    prompt.close();
  }

  return config;
}

function nameFromNotes(notes) {
  const match = /^([^>\r\n]+)>/.exec(notes);
  if (!match) return '';

  const label = match[1].trim();
  const details = notes.slice(match[0].length);
  if (/^NLOV[A-Z0-9]+$/i.test(label) && /^www\.ovpay/i.test(details)) return '';

  const prefix = label.match(processorPrefix);
  let name = label.replace(processorPrefix, '');

  if (prefix?.[1].toLowerCase() === 'sumup') {
    const reference = details.match(/\bKV\d+\s+([A-Z0-9]+)\s+MCC:/i)?.[1];
    if (reference && name.endsWith(` ${reference}`)) {
      name = name.slice(0, -reference.length).trimEnd();
    }
  }

  return name;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.length === 1 && args[0] === '--apply';
  if (args.length && !apply) {
    throw new Error('Usage: node rename-asn-nfc.mjs [--apply]');
  }

  const {
    SURE_BASE_URL: baseUrl,
    SURE_API_TOKEN: apiKey,
    SURE_ASN_ACCOUNT_ID: accountId,
  } = await readConfig();
  const apiUrl = `${baseUrl.replace(/\/+$/, '')}/api/v1`;

  async function request(path, { method = 'GET', body } = {}) {
    const response = await fetch(`${apiUrl}${path}`, {
      method,
      redirect: 'error',
      headers: {
        'X-Api-Key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    if (!response.ok) {
      throw new Error(`${method} ${path}: HTTP ${response.status}`);
    }

    return response.json();
  }

  const account = await request(`/accounts/${encodeURIComponent(accountId)}`);
  if (!/(?:^| - )ASN Checking$/i.test(account.name)) {
    throw new Error(`Expected ASN Checking, got "${account.name}".`);
  }
  console.log(`${apply ? 'Apply' : 'Dry run'}: ${account.name}`);

  const renames = [];
  const seen = new Set();

  for (const search of searches) {
    let totalPages = 1;

    for (let page = 1; page <= totalPages; page++) {
      const query = new URLSearchParams({
        account_id: accountId,
        search,
        page: String(page),
        per_page: '100',
      });
      const { transactions, pagination } = await request(`/transactions?${query}`);
      totalPages = pagination.total_pages;

      for (const transaction of transactions) {
        if (seen.has(transaction.id)) continue;
        if (!genericNames.has(transaction.name)) continue;
        if (!transaction.notes?.includes('Apple Pay betaling')) continue;

        const name = nameFromNotes(transaction.notes);
        if (!name) continue;

        seen.add(transaction.id);
        renames.push({ transaction, name });
      }
    }
  }

  for (const { transaction, name } of renames) {
    console.log(`${transaction.date} ${transaction.id}: ${transaction.name} → ${name}`);
  }

  console.log(`${renames.length} proposed rename(s).`);
  if (!apply) return;

  let updated = 0;
  try {
    for (const { transaction, name } of renames) {
      await request(`/transactions/${transaction.id}`, {
        method: 'PATCH',
        body: { transaction: { name } },
      });
      updated++;
    }
  } finally {
    console.log(`Updated ${updated} of ${renames.length} transaction(s).`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});