const all = ["personal-space"] as const;
const itemsAll = (userId: string) => [...all, "items", userId] as const;
const folderItems = (userId: string, folder: string) =>
  [...itemsAll(userId), folder] as const;

export const personalSpaceKeys = {
  all,
  folders: (userId: string) => [...all, "folders", userId] as const,
  itemsAll,
  folderItems,
  items: (userId: string, folder: string, pageCount: number) =>
    [...folderItems(userId, folder), pageCount] as const,
};
