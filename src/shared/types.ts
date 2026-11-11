export type Role = 'ADMIN' | 'EDITOR' | 'FACTORY_USER' | 'VIEWER';
export type ActorType = 'USER' | 'AGENT';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  isAgent: boolean;
  actorType: ActorType;
  roles: Role[];
}

export interface AuthResult {
  token: string;
  user: AuthUser;
}

export interface RoleInput {
  teamRole?: Role | null;
  factoryRole?: Role | null;
}

export interface FactorySummary {
  id: string;
  uid: string;
  teamId: string;
  name: string;
  alias: string;
  description: string;
  avatar: string;
  definitionMode: string;
}
