import type { DefaultSession } from "next-auth";
import type { Role } from "@prisma/client";

declare module "next-auth" {
  interface User {
    id: string;
    role: Role;
    workspaceId: string;
    sessionVersion: number;
  }

  interface Session {
    user: {
      id: string;
      role: Role;
      workspaceId: string;
      sessionVersion: number;
    } & DefaultSession["user"];
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id?: string;
    role?: Role;
    workspaceId?: string;
    sessionVersion?: number;
  }
}
