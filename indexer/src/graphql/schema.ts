import type {
  SplitDistribution,
  Transfer,
  VestingSchedule,
} from '@prisma/client';
import DataLoader from 'dataloader';
import { GraphQLError } from 'graphql';
import { createSchema } from 'graphql-yoga';
import { DEFAULT_LIMIT, MAX_LIMIT } from '../api';
import { getPrismaClient } from '../lib/prisma';

export function createContext() {
  const prisma = getPrismaClient();
  let latestSupply: Promise<{ supply: string } | null> | undefined;
  return {
    prisma,
    latestSupply: () => (latestSupply ??= prisma.supplyPoint.findFirst({
      orderBy: [{ ledger: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      select: { supply: true },
    })),
    holders: new DataLoader(async (addresses: readonly string[]) => {
      const rows = await prisma.holder.findMany({
        where: { address: { in: [...addresses] } },
      });
      const byAddress = new Map(rows.map((row) => [row.address, row]));
      return addresses.map((address) => byAddress.get(address) ?? null);
    }),
    invoices: new DataLoader(async (ids: readonly string[]) => {
      const rows = await prisma.splitInvoice.findMany({
        where: { invoiceId: { in: [...ids] } },
      });
      const byId = new Map(rows.map((row) => [row.invoiceId, row]));
      return ids.map((id) => byId.get(id) ?? null);
    }),
  };
}

type Context = ReturnType<typeof createContext>;
type PageArgs = { limit?: number | null; cursor?: string | null; fromLedger?: number | null };
type AddressArgs = PageArgs & { address?: string | null };
type InvoiceArgs = PageArgs & { invoiceId?: string | null };

function ledgerFilter({ fromLedger }: PageArgs) {
  if (fromLedger != null && fromLedger < 0) {
    throw new GraphQLError('fromLedger must be a non-negative integer');
  }
  return fromLedger == null ? undefined : { gte: fromLedger };
}

type PageOptions = {
  orderBy: [{ createdAt: 'desc' }, { id: 'desc' }];
  take: number;
  cursor?: { id: string };
  skip?: number;
};

async function page<Row extends { id: string }>(
  args: PageArgs,
  findMany: (options: PageOptions) => Promise<Row[]>,
) {
  const limit = Math.min(args.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
  if (limit < 1) throw new GraphQLError('limit must be an integer >= 1');
  const rows = await findMany({
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(args.cursor ? { cursor: { id: args.cursor }, skip: 1 } : {}),
  });
  const nodes = rows.slice(0, limit);
  return {
    nodes,
    nextCursor: rows.length > limit ? nodes[nodes.length - 1].id : null,
  };
}

export const schema = createSchema<Context>({
  typeDefs: /* GraphQL */ `
    type Query {
      token: Token
      holder(address: String!): Holder
      holders(address: String, fromLedger: Int, limit: Int = ${DEFAULT_LIMIT}, cursor: ID): HolderPage!
      transfers(address: String, fromLedger: Int, limit: Int = ${DEFAULT_LIMIT}, cursor: ID): TransferPage!
      vestingSchedules(address: String, fromLedger: Int, limit: Int = ${DEFAULT_LIMIT}, cursor: ID): VestingSchedulePage!
      vestingClaims(address: String, fromLedger: Int, limit: Int = ${DEFAULT_LIMIT}, cursor: ID): VestingClaimPage!
      splitInvoice(invoiceId: ID!): SplitInvoice
      splitInvoices(fromLedger: Int, limit: Int = ${DEFAULT_LIMIT}, cursor: ID): SplitInvoicePage!
      splitDistributions(invoiceId: ID, fromLedger: Int, limit: Int = ${DEFAULT_LIMIT}, cursor: ID): SplitDistributionPage!
    }

    """The configured indexed contract; token data is null until a supply event is indexed."""
    type Token {
      id: ID!
      totalSupply: String
    }

    type Holder {
      id: ID!
      address: String!
      balance: String!
      ledger: Int!
      updatedAt: String!
    }

    type Transfer {
      id: ID!
      from: String!
      to: String!
      amount: String!
      ledger: Int!
      txHash: String!
      createdAt: String!
      """Current balance record for the sender, or null if not indexed or zero."""
      sender: Holder
      """Current balance record for the recipient, or null if not indexed or zero."""
      recipient: Holder
    }

    """Creation snapshot, not mutable on-chain schedule state."""
    type VestingSchedule {
      id: ID!
      scheduleId: ID!
      beneficiary: String!
      amount: String!
      cliffLedger: String!
      endLedger: String!
      revocable: Boolean!
      ledger: Int!
      txHash: String!
      createdAt: String!
    }

    type VestingClaim {
      id: ID!
      beneficiary: String!
      amount: String!
      ledger: Int!
      txHash: String!
      createdAt: String!
    }

    """Creation snapshot, not mutable on-chain invoice state."""
    type SplitInvoice {
      id: ID!
      invoiceId: ID!
      totalAmount: String!
      ledger: Int!
      txHash: String!
      createdAt: String!
    }

    type SplitDistribution {
      id: ID!
      invoiceId: ID!
      recipient: String!
      amount: String!
      ledger: Int!
      txHash: String!
      createdAt: String!
      invoice: SplitInvoice
    }

    type HolderPage { nodes: [Holder!]!, nextCursor: ID }
    type TransferPage { nodes: [Transfer!]!, nextCursor: ID }
    type VestingSchedulePage { nodes: [VestingSchedule!]!, nextCursor: ID }
    type VestingClaimPage { nodes: [VestingClaim!]!, nextCursor: ID }
    type SplitInvoicePage { nodes: [SplitInvoice!]!, nextCursor: ID }
    type SplitDistributionPage { nodes: [SplitDistribution!]!, nextCursor: ID }
  `,
  resolvers: {
    Query: {
      token: () => (process.env.CONTRACT_ID ? { id: process.env.CONTRACT_ID } : null),
      holder: (_parent, { address }: { address: string }, { holders }) => holders.load(address),
      holders: (_parent, args: AddressArgs, { prisma }) =>
        page(args, (options) => prisma.holder.findMany({
          ...options,
          where: { address: args.address || undefined, ledger: ledgerFilter(args) },
        })),
      transfers: (_parent, args: AddressArgs, { prisma }) =>
        page(args, (options) => prisma.transfer.findMany({
          ...options,
          where: {
            OR: args.address ? [{ from: args.address }, { to: args.address }] : undefined,
            ledger: ledgerFilter(args),
          },
        })),
      vestingSchedules: (_parent, args: AddressArgs, { prisma }) =>
        page(args, (options) => prisma.vestingSchedule.findMany({
          ...options,
          where: { beneficiary: args.address || undefined, ledger: ledgerFilter(args) },
        })),
      vestingClaims: (_parent, args: AddressArgs, { prisma }) =>
        page(args, (options) => prisma.vestingClaim.findMany({
          ...options,
          where: { beneficiary: args.address || undefined, ledger: ledgerFilter(args) },
        })),
      splitInvoice: (_parent, { invoiceId }: { invoiceId: string }, { invoices }) =>
        invoices.load(invoiceId),
      splitInvoices: (_parent, args: PageArgs, { prisma }) =>
        page(args, (options) => prisma.splitInvoice.findMany({
          ...options,
          where: { ledger: ledgerFilter(args) },
        })),
      splitDistributions: (_parent, args: InvoiceArgs, { prisma }) =>
        page(args, (options) => prisma.splitDistribution.findMany({
          ...options,
          where: { invoiceId: args.invoiceId || undefined, ledger: ledgerFilter(args) },
        })),
    },
    Token: {
      totalSupply: async (_parent, _args, { latestSupply }) =>
        (await latestSupply())?.supply ?? null,
    },
    Holder: { updatedAt: (row: { updatedAt: Date }) => row.updatedAt.toISOString() },
    Transfer: {
      createdAt: (row: Transfer) => row.createdAt.toISOString(),
      sender: (row: Transfer, _args, { holders }) => holders.load(row.from),
      recipient: (row: Transfer, _args, { holders }) => holders.load(row.to),
    },
    VestingSchedule: {
      createdAt: (row: VestingSchedule) => row.createdAt.toISOString(),
      cliffLedger: (row: VestingSchedule) => row.cliffLedger.toString(),
      endLedger: (row: VestingSchedule) => row.endLedger.toString(),
    },
    VestingClaim: { createdAt: (row: { createdAt: Date }) => row.createdAt.toISOString() },
    SplitInvoice: { createdAt: (row: { createdAt: Date }) => row.createdAt.toISOString() },
    SplitDistribution: {
      createdAt: (row: SplitDistribution) => row.createdAt.toISOString(),
      invoice: (row: SplitDistribution, _args, { invoices }) => invoices.load(row.invoiceId),
    },
  },
});
