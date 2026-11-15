export type CsvImportOptions = {
  path: string;
  tableName: string;
  withHeader: boolean;
  autoDetectTypes: boolean;
  delimiter: string;
  replace: boolean;
};
