export interface Scenario {
  id: string
  title: string
  badge: string
  file: string
  instruction: string
  code: string
  simulatedEdit: { remove: string; insert: string }
}

export const scenarios: Scenario[] = [
  {
    id: 'interface-field',
    title: 'Interface field',
    badge: 'SCHEMA UPDATE',
    file: 'users.ts',
    instruction: 'Add role: "admin" | "member"; below email in the User interface.',
    simulatedEdit: { remove: '  email: string;', insert: '  email: string;\n  role: "admin" | "member";' },
    code: `interface User {
  id: number;
  name: string;
  email: string;
}

const currentUser: User = {
  id: 1,
  name: "Ada Lovelace",
  email: "ada@example.com",
};

const team: User[] = [
  {
    id: 2,
    name: "Grace Hopper",
    email: "grace@example.com",
  },
  {
    id: 3,
    name: "Katherine Johnson",
    email: "katherine@example.com",
  },
];

function createGuest(): User {
  return {
    id: 0,
    name: "Guest",
    email: "guest@example.com",
  };
}
`,
  },
  {
    id: 'signature',
    title: 'Function signature',
    badge: 'CALL-SITE UPDATE',
    file: 'pricing.ts',
    instruction: 'Add , currency: string after amount: number in formatPrice.',
    simulatedEdit: { remove: 'amount: number)', insert: 'amount: number, currency: string)' },
    code: `function formatPrice(amount: number): string {
  return amount.toFixed(2);
}

const checkout = {
  subtotal: formatPrice(48.5),
  shipping: formatPrice(5.99),
  total: formatPrice(54.49),
};

export { checkout };
`,
  },
  {
    id: 'parameter',
    title: 'Parameter rename',
    badge: 'SYMBOL REFACTOR',
    file: 'permissions.ts',
    instruction: 'Rename userId to accountId in the fetchUserPermissions parameter list.',
    simulatedEdit: { remove: 'userId: string', insert: 'accountId: string' },
    code: `const permissionCache = new Map<string, string[]>();

async function fetchUserPermissions(userId: string) {
  const cached = permissionCache.get(userId);
  if (cached) return cached;

  const response = await fetch(\`/api/users/\${userId}/permissions\`);
  if (!response.ok) throw new Error("Permission lookup failed");

  const permissions: string[] = await response.json();
  permissionCache.set(userId, permissions);
  return permissions;
}
`,
  },
  {
    id: 'union',
    title: 'Union & switch',
    badge: 'EXHAUSTIVENESS',
    file: 'orders.ts',
    instruction: 'Extend OrderStatus with | "cancelled" before the semicolon.',
    simulatedEdit: { remove: '| "shipped";', insert: '| "shipped" | "cancelled";' },
    code: `type OrderStatus = "pending" | "paid" | "shipped";

function statusLabel(status: OrderStatus): string {
  switch (status) {
    case "pending":
      return "Pending";
    case "paid":
      return "Paid";
    case "shipped":
      return "Shipped";
  }
}

function statusTone(status: OrderStatus): string {
  switch (status) {
    case "pending":
      return "amber";
    case "paid":
      return "blue";
    case "shipped":
      return "green";
  }
}
`,
  },
  {
    id: 'property',
    title: 'Property rename',
    badge: 'SCHEMA REFACTOR',
    file: 'client.ts',
    instruction: 'Rename timeoutMs to requestTimeoutMs in the ClientConfig interface.',
    simulatedEdit: { remove: '  timeoutMs: number;', insert: '  requestTimeoutMs: number;' },
    code: `interface ClientConfig {
  baseUrl: string;
  timeoutMs: number;
}

const api: ClientConfig = {
  baseUrl: "https://api.example.com",
  timeoutMs: 3_000,
};

const local: ClientConfig = {
  baseUrl: "http://localhost:3000",
  timeoutMs: 500,
};

function createClient(config: ClientConfig) {
  return {
    url: config.baseUrl,
    signal: () => AbortSignal.timeout(config.timeoutMs),
  };
}

export const clients = [createClient(api), createClient(local)];
`,
  },
]

export function simulateFirstEdit(scenario: Scenario) {
  const { remove, insert } = scenario.simulatedEdit
  const from = scenario.code.indexOf(remove)
  return { from, to: from + remove.length, insert }
}
