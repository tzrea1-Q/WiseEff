import type { User } from "@/domain/prototype/types";

export function userAccountIdentifier(user: User) {
  return user.username ?? user.email ?? "账号标识未记录";
}
