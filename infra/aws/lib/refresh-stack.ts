import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import type * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import type * as s3 from "aws-cdk-lib/aws-s3";
import * as ssm from "aws-cdk-lib/aws-ssm";
import type { Construct } from "constructs";
import { DATA_LAYOUT } from "./data-stack.js";
import { PythonDepsLayer } from "./python-deps-layer.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const REFRESH_LAMBDA_DIR = path.join(here, "..", "lambdas", "refresh");
export const REFRESH_CODE_EXCLUDE = [
  "*",
  ".*",
  "!refresh.py",
  "!early_warning.py",
  "!alerts.py",
  "!goes_watch.py",
  "!targeting.py",
  "!subscriptions.py",
  "!dynamo_store.py",
  "!telegram_bot.py",
  "!fire_check.py",
  "!notifier.py",
  "!subscriber_alerts.py",
  "!fire_alerts.py",
  "!alerts_api.py",
  "!alert_text.py",
  "!places.py",
  "!push.py",
];

function logGroupFor(scope: Construct, id: string): logs.LogGroup {
  return new logs.LogGroup(scope, id, {
    retention: logs.RetentionDays.ONE_WEEK,
    removalPolicy: RemovalPolicy.DESTROY,
  });
}

export const FIRMS_SOURCES = ["MODIS_NRT", "VIIRS_NOAA20_NRT", "VIIRS_NOAA21_NRT"];

export const ALERT_PARAMETERS = {
  emailFrom: "/aeros/alerts/email-from",
  emailTo: "/aeros/alerts/email-to",
  telegramToken: "/aeros/alerts/telegram-token",
  telegramChatId: "/aeros/alerts/telegram-chat-id",
  resendKey: "/aeros/alerts/resend-api-key",
} as const;

export const PUSH_PARAMETERS = {
  vapidPrivateKey: "/aeros/alerts/vapid-private-key",
  vapidPublicKey: "/aeros/alerts/vapid-public-key",
} as const;

export const SUBSCRIPTION_PARAMETERS = {
  telegramWebhookSecret: "/aeros/alerts/telegram-webhook-secret",
  telegramBot: "/aeros/alerts/telegram-bot",
} as const;

const TABLE_ACTIONS = [
  "dynamodb:GetItem",
  "dynamodb:PutItem",
  "dynamodb:DeleteItem",
  "dynamodb:Scan",
];

export function grantSubscriptionsTable(fn: lambda.Function, table: dynamodb.ITable): void {
  fn.addToRolePolicy(
    new iam.PolicyStatement({ actions: TABLE_ACTIONS, resources: [table.tableArn] }),
  );
}

export function grantFireCheck(fn: lambda.Function, bucket: s3.IBucket): void {
  fn.addToRolePolicy(
    new iam.PolicyStatement({
      actions: ["s3:GetObject"],
      resources: [
        bucket.arnForObjects(DATA_LAYOUT.goesLatestKey),
        bucket.arnForObjects(`${DATA_LAYOUT.rawFirmsPrefix}nrt/*`),
      ],
    }),
  );
}

export function grantParameters(
  stack: Stack,
  fn: lambda.Function,
  names: readonly string[],
): void {
  fn.addToRolePolicy(
    new iam.PolicyStatement({
      actions: ["ssm:GetParameter"],
      resources: names.map((name) =>
        stack.formatArn({ service: "ssm", resource: "parameter", resourceName: name.slice(1) }),
      ),
    }),
  );
}

export interface RefreshStackProps extends StackProps {
  readonly dataBucket: s3.IBucket;
  readonly subscriptionsTable: dynamodb.ITable;
  readonly firmsMapKeyParameter: string;
  readonly firmsArea: string;
  readonly reservedConcurrency: number;
  readonly webUrl: string;
  readonly alertRegionName: string;
  readonly alertEmailIdentity?: string;
}

export class RefreshStack extends Stack {
  readonly handler: lambda.Function;
  readonly goesWatch: lambda.Function;
  readonly telegramWebhook: lambda.Function;
  readonly layer: PythonDepsLayer;

  constructor(scope: Construct, id: string, props: RefreshStackProps) {
    super(scope, id, props);

    const mapKey = ssm.StringParameter.fromSecureStringParameterAttributes(this, "FirmsMapKey", {
      parameterName: props.firmsMapKeyParameter,
    });

    const logGroup = logGroupFor(this, "RefreshHandlerLogs");
    this.layer = new PythonDepsLayer(this, "PythonDeps");

    this.handler = new lambda.Function(this, "RefreshHandler", {
      description: "Daily FIRMS NRT download, early warning and fire alerts",
      runtime: lambda.Runtime.PYTHON_3_12,
      architecture: lambda.Architecture.ARM_64,
      handler: "refresh.handler",
      code: lambda.Code.fromAsset(REFRESH_LAMBDA_DIR, {
        exclude: REFRESH_CODE_EXCLUDE,
      }),
      layers: [this.layer],
      memorySize: 512,
      timeout: Duration.minutes(5),
      reservedConcurrentExecutions: props.reservedConcurrency || undefined,
      logGroup,
      environment: {
        DATA_BUCKET: props.dataBucket.bucketName,
        RAW_PREFIX: DATA_LAYOUT.rawFirmsPrefix,
        FIRMS_MAP_KEY_PARAMETER: props.firmsMapKeyParameter,
        FIRMS_AREA: props.firmsArea,
        FIRMS_SOURCES: FIRMS_SOURCES.join(","),
        FIRMS_DAYS_BACK: "7",
        EARLY_WARNING_KEY: DATA_LAYOUT.earlyWarningKey,
        CELLS_KEY: DATA_LAYOUT.cellsKey,
        HOTSPOTS_KEY: DATA_LAYOUT.hotspotsKey,
        DUCKDB_HTTPFS: "/opt/duckdb/httpfs.duckdb_extension",
        ALERT_STATE_KEY: DATA_LAYOUT.alertStateKey,
        ALERT_WEB_URL: props.webUrl,
        ALERT_REGION_NAME: props.alertRegionName,
        ALERT_EMAIL_FROM_PARAMETER: ALERT_PARAMETERS.emailFrom,
        ALERT_EMAIL_TO_PARAMETER: ALERT_PARAMETERS.emailTo,
        ALERT_TELEGRAM_TOKEN_PARAMETER: ALERT_PARAMETERS.telegramToken,
        ALERT_TELEGRAM_CHAT_PARAMETER: ALERT_PARAMETERS.telegramChatId,
        ALERT_RESEND_KEY_PARAMETER: ALERT_PARAMETERS.resendKey,
      },
    });
    mapKey.grantRead(this.handler);
    props.dataBucket.grantPut(this.handler, `${DATA_LAYOUT.rawFirmsPrefix}*`);
    props.dataBucket.grantPut(this.handler, DATA_LAYOUT.earlyWarningKey);
    props.dataBucket.grantRead(this.handler, `${DATA_LAYOUT.harmonizedPrefix}*`);
    props.dataBucket.grantRead(this.handler, DATA_LAYOUT.alertStateKey);
    props.dataBucket.grantPut(this.handler, DATA_LAYOUT.alertStateKey);

    this.grantAlerts(this.handler, props);

    this.goesWatch = this.goesWatchFunction(props, logGroupFor(this, "GoesWatchLogs"));
    this.telegramWebhook = this.telegramWebhookFunction(props, logGroupFor(this, "TelegramWebhookLogs"));

    new events.Rule(this, "DailyRefresh", {
      description: "Pull the latest FIRMS NRT detections and publish the early warning",
      schedule: events.Schedule.cron({ minute: "0", hour: "6" }),
      targets: [new targets.LambdaFunction(this.handler, { retryAttempts: 2 })],
    });
  }

  private goesWatchFunction(props: RefreshStackProps, logGroup: logs.LogGroup): lambda.Function {
    const fn = new lambda.Function(this, "GoesWatchHandler", {
      description: "GOES-19 fire pixels every 10 minutes and fast fire alerts",
      runtime: lambda.Runtime.PYTHON_3_12,
      architecture: lambda.Architecture.ARM_64,
      handler: "goes_watch.handler",
      code: lambda.Code.fromAsset(REFRESH_LAMBDA_DIR, { exclude: REFRESH_CODE_EXCLUDE }),
      layers: [this.layer],
      memorySize: 512,
      timeout: Duration.minutes(2),
      reservedConcurrentExecutions: props.reservedConcurrency || undefined,
      logGroup,
      environment: {
        DATA_BUCKET: props.dataBucket.bucketName,
        FIRMS_AREA: props.firmsArea,
        GOES_LATEST_KEY: DATA_LAYOUT.goesLatestKey,
        CELLS_KEY: DATA_LAYOUT.cellsKey,
        DUCKDB_HTTPFS: "/opt/duckdb/httpfs.duckdb_extension",
        ALERT_STATE_KEY: DATA_LAYOUT.alertStateKey,
        GOES_ALERT_STATE_KEY: DATA_LAYOUT.goesAlertStateKey,
        ALERT_WEB_URL: props.webUrl,
        ALERT_REGION_NAME: props.alertRegionName,
        ALERT_EMAIL_FROM_PARAMETER: ALERT_PARAMETERS.emailFrom,
        ALERT_EMAIL_TO_PARAMETER: ALERT_PARAMETERS.emailTo,
        ALERT_TELEGRAM_TOKEN_PARAMETER: ALERT_PARAMETERS.telegramToken,
        ALERT_TELEGRAM_CHAT_PARAMETER: ALERT_PARAMETERS.telegramChatId,
        ALERT_RESEND_KEY_PARAMETER: ALERT_PARAMETERS.resendKey,
        VAPID_PRIVATE_KEY_PARAMETER: PUSH_PARAMETERS.vapidPrivateKey,
        SUBSCRIPTIONS_TABLE: props.subscriptionsTable.tableName,
        WIND_KEY: DATA_LAYOUT.windKey,
      },
    });
    props.dataBucket.grantPut(fn, DATA_LAYOUT.goesLatestKey);
    props.dataBucket.grantRead(fn, DATA_LAYOUT.cellsKey);
    props.dataBucket.grantRead(fn, DATA_LAYOUT.goesAlertStateKey);
    props.dataBucket.grantPut(fn, DATA_LAYOUT.goesAlertStateKey);
    props.dataBucket.grantRead(fn, DATA_LAYOUT.windKey);
    grantParameters(this, fn, [PUSH_PARAMETERS.vapidPrivateKey]);
    grantSubscriptionsTable(fn, props.subscriptionsTable);
    this.grantAlerts(fn, props);

    new events.Rule(this, "GoesWatchSchedule", {
      description: "Read the newest GOES-19 fire scans and publish the active fires",
      schedule: events.Schedule.rate(Duration.minutes(10)),
      targets: [new targets.LambdaFunction(fn, { retryAttempts: 0 })],
    });
    return fn;
  }

  private telegramWebhookFunction(
    props: RefreshStackProps,
    logGroup: logs.LogGroup,
  ): lambda.Function {
    const fn = new lambda.Function(this, "TelegramWebhookHandler", {
      description: "Telegram bot webhook: alert subscriptions and fire reports",
      runtime: lambda.Runtime.PYTHON_3_12,
      architecture: lambda.Architecture.ARM_64,
      handler: "alerts_api.webhook",
      code: lambda.Code.fromAsset(REFRESH_LAMBDA_DIR, { exclude: REFRESH_CODE_EXCLUDE }),
      layers: [this.layer],
      memorySize: 256,
      timeout: Duration.seconds(15),
      logGroup,
      environment: {
        SUBSCRIPTIONS_TABLE: props.subscriptionsTable.tableName,
        FIRMS_AREA: props.firmsArea,
        ALERT_WEB_URL: props.webUrl,
        ALERT_TELEGRAM_TOKEN_PARAMETER: ALERT_PARAMETERS.telegramToken,
        ALERT_TELEGRAM_WEBHOOK_SECRET_PARAMETER: SUBSCRIPTION_PARAMETERS.telegramWebhookSecret,
        DATA_BUCKET: props.dataBucket.bucketName,
        GOES_LATEST_KEY: DATA_LAYOUT.goesLatestKey,
        RAW_PREFIX: DATA_LAYOUT.rawFirmsPrefix,
      },
    });
    grantSubscriptionsTable(fn, props.subscriptionsTable);
    grantFireCheck(fn, props.dataBucket);
    grantParameters(this, fn, [
      ALERT_PARAMETERS.telegramToken,
      SUBSCRIPTION_PARAMETERS.telegramWebhookSecret,
    ]);
    const url = fn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });
    fn.addPermission("PublicInvokeViaUrl", {
      principal: new iam.AnyPrincipal(),
      action: "lambda:InvokeFunction",
      invokedViaFunctionUrl: true,
    });
    new CfnOutput(this, "TelegramWebhookUrl", {
      value: url.url,
      description: "Pass it to Telegram's setWebhook together with a secret_token",
    });
    return fn;
  }

  private grantAlerts(fn: lambda.Function, props: RefreshStackProps): void {
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter"],
        resources: Object.values(ALERT_PARAMETERS).map((name) =>
          this.formatArn({ service: "ssm", resource: "parameter", resourceName: name.slice(1) }),
        ),
      }),
    );
    if (props.alertEmailIdentity) {
      fn.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ["ses:SendEmail"],
          resources: [
            this.formatArn({
              service: "ses",
              resource: "identity",
              resourceName: props.alertEmailIdentity,
            }),
          ],
        }),
      );
    }
  }
}
