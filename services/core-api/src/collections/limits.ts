// MySQL follows at most 15 levels of ON DELETE CASCADE. A collection, its
// folders, a request, its versions and their comments must fit in that.
export const MAX_FOLDER_DEPTH = 10;
