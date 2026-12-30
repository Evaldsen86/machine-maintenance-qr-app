import { mockUsers } from '@/data/mockData';
import { User } from '@/types';

// Demo only: any password is accepted for the fictional example users.
export const findDemoUser = (email: string): User | null => {
  const user = mockUsers.find((u) => u.email.toLowerCase() === email.toLowerCase());
  return user ? { ...user, profileImage: user.profileImage || null } : null;
};
