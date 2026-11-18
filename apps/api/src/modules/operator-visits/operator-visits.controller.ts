import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  Req,
  Headers,
} from "@nestjs/common";
import type { Request } from "express";
import { Auth, Can } from "../auth/guards.js";
import type { AuthContext } from "../auth/auth.types.js";
import { auditIp } from "../../common/audit-ip.js";
import { OperatorVisitsService } from "./operator-visits.service.js";
@Controller("v1/profiles/:profileId/operator-visits")
export class OperatorVisitsController {
  constructor(private readonly visits: OperatorVisitsService) {}
  @Get() @Can("operator_marks.write") list(
    @Auth() a: AuthContext,
    @Param("profileId") p: string,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.visits.list(a.user, p, q, false, auditIp(r));
  }
  @Post() @Can("operator_marks.write") create(
    @Auth() a: AuthContext,
    @Param("profileId") p: string,
    @Body() b: unknown,
    @Headers("idempotency-key") k: unknown,
    @Req() r: Request,
  ) {
    return this.visits.create(a.user, p, b, k, auditIp(r));
  }
  @Get(":visitId") @Can("operator_marks.write") read(
    @Auth() a: AuthContext,
    @Param("profileId") p: string,
    @Param("visitId") id: string,
    @Req() r: Request,
  ) {
    return this.visits.read(a.user, p, id, false, auditIp(r));
  }
}
@Controller("v1/profiles/:profileId/operator-visit-reviews")
export class OperatorVisitReviewsController {
  constructor(private readonly visits: OperatorVisitsService) {}
  @Get() @Can("imbc_records.read") list(
    @Auth() a: AuthContext,
    @Param("profileId") p: string,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.visits.list(a.user, p, q, true, auditIp(r));
  }
  @Get(":visitId") @Can("imbc_records.read") read(
    @Auth() a: AuthContext,
    @Param("profileId") p: string,
    @Param("visitId") id: string,
    @Req() r: Request,
  ) {
    return this.visits.read(a.user, p, id, true, auditIp(r));
  }
  @Get(":visitId/history") @Can("imbc_records.read") history(
    @Auth() a: AuthContext,
    @Param("profileId") p: string,
    @Param("visitId") id: string,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.visits.history(a.user, p, id, q, auditIp(r));
  }
  @Post(":visitId/decision") @Can("imbc_records.edit") decide(
    @Auth() a: AuthContext,
    @Param("profileId") p: string,
    @Param("visitId") id: string,
    @Body() b: unknown,
    @Headers("idempotency-key") k: unknown,
    @Req() r: Request,
  ) {
    return this.visits.decide(a.user, p, id, b, k, auditIp(r));
  }
}
