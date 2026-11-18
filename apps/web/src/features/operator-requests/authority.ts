import {ApiError} from "@/lib/api";
export const requestTerminal=(e:unknown)=>e instanceof ApiError&&[401,403,404].includes(e.status);
