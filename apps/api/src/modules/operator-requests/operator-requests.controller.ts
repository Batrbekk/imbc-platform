import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Headers,
  Query,
  Req,
  HttpCode,
} from "@nestjs/common";
import type { Request } from "express";
import { Auth, Can, CanInClass } from "../auth/guards.js";
import type { AuthContext } from "../auth/auth.types.js";
import { auditIp } from "../../common/audit-ip.js";
import { OperatorRequestsService } from "./operator-requests.service.js";
@Controller("v1/operator/imbc-requests")
export class OwnImbcRequestsController {
  constructor(private readonly s: OperatorRequestsService) {}
  @Get() @CanInClass("imbc_request.read", "d_operator") list(
    @Auth() a: AuthContext,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.s.list(a.user, "imbc_request", "operator", q, auditIp(r));
  }
  @Get(":id") @CanInClass("imbc_request.read", "d_operator") read(
    @Auth() a: AuthContext,
    @Param("id") id: string,
    @Req() r: Request,
  ) {
    return this.s.readCurrent(a.user, "imbc_request", "operator", id, auditIp(r));
  }
  @Post() @Can("imbc_request.send") create(
    @Auth() a: AuthContext,
    @Body() b: unknown,
    @Headers("idempotency-key") k: unknown,
    @Req() r: Request,
  ) {
    return this.s.create(a.user, "imbc_request", b, k, null, auditIp(r));
  }
}
@Controller("v1/operator/manufacturer-requests")
export class OwnManufacturerRequestsController {
  constructor(private readonly s: OperatorRequestsService) {}
  @Get() @CanInClass("operator_request.read", "d_operator") list(
    @Auth() a: AuthContext,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.s.list(a.user, "operator_request", "operator", q, auditIp(r));
  }
  @Get(":id") @CanInClass("operator_request.read", "d_operator") read(
    @Auth() a: AuthContext,
    @Param("id") id: string,
    @Req() r: Request,
  ) {
    return this.s.readCurrent(a.user, "operator_request", "operator", id, auditIp(r));
  }
}
@Controller("v1/profiles/:profileId/operator-requests")
export class SendManufacturerRequestController {
  constructor(private readonly s: OperatorRequestsService) {}
  @Post() @Can("operator_request.send") create(
    @Auth() a: AuthContext,
    @Param("profileId") p: string,
    @Body() b: unknown,
    @Headers("idempotency-key") k: unknown,
    @Req() r: Request,
  ) {
    return this.s.create(a.user, "operator_request", b, k, p, auditIp(r));
  }
}
@Controller("v1/imbc/imbc-requests")
export class StaffImbcRequestsController {
  constructor(private readonly s: OperatorRequestsService) {}
  @Get() @Can("imbc_request.read") list(
    @Auth() a: AuthContext,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.s.list(a.user, "imbc_request", "staff", q, auditIp(r));
  }
  @Get(":id") @Can("imbc_request.read") read(
    @Auth() a: AuthContext,
    @Param("id") id: string,
    @Req() r: Request,
  ) {
    return this.s.readCurrent(a.user, "imbc_request", "staff", id, auditIp(r));
  }
  @Post(":id/answer") @HttpCode(200) @Can("imbc_request.answer") answer(
    @Auth() a: AuthContext,
    @Param("id") id: string,
    @Body() b: unknown,
    @Headers("idempotency-key") k: unknown,
    @Req() r: Request,
  ) {
    return this.s.answer(a.user, "imbc_request", id, b, k, auditIp(r));
  }
}
@Controller("v1/imbc/operator-requests")
export class StaffOperatorRequestsController {
  constructor(private readonly s: OperatorRequestsService) {}
  @Get() @Can("operator_request.read") list(
    @Auth() a: AuthContext,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.s.list(a.user, "operator_request", "staff", q, auditIp(r));
  }
  @Get(":id") @Can("operator_request.read") read(
    @Auth() a: AuthContext,
    @Param("id") id: string,
    @Req() r: Request,
  ) {
    return this.s.readCurrent(a.user, "operator_request", "staff", id, auditIp(r));
  }
}
@Controller("v1/manufacturer/operator-requests")
export class ManufacturerRequestsController {
  constructor(private readonly s: OperatorRequestsService) {}
  @Get() @CanInClass("operator_request.read", "b_manufacturer") list(
    @Auth() a: AuthContext,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.s.list(
      a.user,
      "operator_request",
      "manufacturer",
      q,
      auditIp(r),
    );
  }
  @Get(":id") @CanInClass("operator_request.read", "b_manufacturer") read(
    @Auth() a: AuthContext,
    @Param("id") id: string,
    @Req() r: Request,
  ) {
    return this.s.readCurrent(
      a.user,
      "operator_request",
      "manufacturer",
      id,
      auditIp(r),
    );
  }
  @Post(":id/reply") @HttpCode(200) @Can("operator_request.reply") reply(
    @Auth() a: AuthContext,
    @Param("id") id: string,
    @Body() b: unknown,
    @Headers("idempotency-key") k: unknown,
    @Req() r: Request,
  ) {
    return this.s.answer(a.user, "operator_request", id, b, k, auditIp(r));
  }
}
@Controller("v1/imbc/request-reconciliation")
export class RequestReconciliationController {
  constructor(private readonly s: OperatorRequestsService) {}
  @Get() @Can("imbc_request.read") list(
    @Auth() a: AuthContext,
    @Query() q: unknown,
    @Req() r: Request,
  ) {
    return this.s.reconciliation(a.user, q, auditIp(r));
  }
}
