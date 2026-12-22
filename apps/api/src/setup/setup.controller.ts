import { Body, Controller, Get, Inject, Post, Req } from "@nestjs/common";
import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";
import type { FastifyRequest } from "fastify";
import { SetupService } from "./setup.service.js";

class BootstrapDto {
  @IsString()
  @MinLength(8)
  @MaxLength(256)
  bootstrapToken!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(32)
  username!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(120)
  displayName!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(256)
  password!: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  institutionName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  institutionShortName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  timeZone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  locale?: string;
}

@Controller("setup")
export class SetupController {
  constructor(
    @Inject(SetupService) private readonly setupService: SetupService,
  ) {}

  @Get("status")
  status() {
    return this.setupService.getStatus();
  }

  @Post("bootstrap")
  bootstrap(@Body() body: BootstrapDto, @Req() request: FastifyRequest) {
    return this.setupService.bootstrap(body, request.ip);
  }
}
