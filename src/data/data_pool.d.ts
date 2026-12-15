declare module '*/data_pool.json' {
  export interface EmailDataPool {
    first_names: string[];
    nicknames: string[];
    last_names: string[];
    nouns: string[];
    separators: string[];
    digits: {
      min: number;
      max: number;
    };
  }
  const dataPool: EmailDataPool;
  export default dataPool;
}
