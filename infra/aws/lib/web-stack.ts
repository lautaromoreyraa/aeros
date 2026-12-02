import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import type * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";
import { DATA_LAYOUT } from "./data-stack.js";
import { PythonDepsLayer } from "./python-deps-layer.js";
import {
  ALERT_PARAMETERS,
  REFRESH_CODE_EXCLUDE,
  REFRESH_LAMBDA_DIR,
  SUBSCRIPTION_PARAMETERS,
  PUSH_PARAMETERS,
  grantParameters,
  grantFireCheck,
  grantSubscriptionsTable,
} from "./refresh-stack.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const API_LAMBDA_DIR = path.join(here, "..", "lambdas", "api");

export interface WebStackProps extends StackProps {
  readonly dataBucket: s3.IBucket;
  readonly apiReservedConcurrency: number;
  readonly subscriptionsTable: dynamodb.ITable;
  readonly firmsArea: string;
  readonly webUrl: string;
  readonly alertEmailIdentity?: string;
  readonly domainName?: string;
  readonly certificateArn?: string;
}

const SPA_REWRITE = `
function handler(event) {
  var request = event.request;
  var last = request.uri.split('/').pop();
  if (last.indexOf('.') === -1) {
    request.uri = '/index.html';
  }
  return request;
}
`;

export class WebStack extends Stack {
  readonly bucket: s3.Bucket;
  readonly distribution: cloudfront.Distribution;
  readonly apiHandler: lambda.Function;
  readonly alertsHandler: lambda.Function;
  private layer!: PythonDepsLayer;

  constructor(scope: Construct, id: string, props: WebStackProps) {
    super(scope, id, props);

    this.bucket = new s3.Bucket(this, "WebBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      minimumTLSVersion: 1.2,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    this.layer = new PythonDepsLayer(this, "PythonDeps");
    this.apiHandler = this.apiFunction(props);
    const apiUrl = this.apiHandler.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.AWS_IAM });
    const apiOrigin = origins.FunctionUrlOrigin.withOriginAccessControl(apiUrl, {
      readTimeout: Duration.seconds(30),
    });

    this.alertsHandler = this.alertsFunction(props);
    const alertsUrl = this.alertsHandler.addFunctionUrl({
      authType: lambda.FunctionUrlAuthType.AWS_IAM,
    });
    const alertsOrigin = origins.FunctionUrlOrigin.withOriginAccessControl(alertsUrl, {
      readTimeout: Duration.seconds(30),
    });

    const headers = this.securityHeaders();
    const certificate = props.certificateArn
      ? acm.Certificate.fromCertificateArn(this, "Certificate", props.certificateArn)
      : undefined;

    this.distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: "aeros web and API",
      defaultRootObject: "index.html",
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_ALL,
      domainNames: props.domainName ? [props.domainName] : undefined,
      certificate,
      minimumProtocolVersion: certificate
        ? cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021
        : undefined,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(this.bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        compress: true,
        functionAssociations: [
          {
            eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
            function: new cloudfront.Function(this, "SpaRewrite", {
              comment: "Serve index.html for client-side routes",
              runtime: cloudfront.FunctionRuntime.JS_2_0,
              code: cloudfront.FunctionCode.fromInline(SPA_REWRITE),
            }),
          },
        ],
      },
      additionalBehaviors: {
        "/api/early-warning": {
          origin: apiOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
          cachePolicy: new cloudfront.CachePolicy(this, "EarlyWarningCache", {
            comment: "aeros early warning, refreshed daily",
            defaultTtl: Duration.minutes(15),
            minTtl: Duration.seconds(0),
            maxTtl: Duration.hours(1),
            enableAcceptEncodingGzip: true,
            enableAcceptEncodingBrotli: true,
          }),
          responseHeadersPolicy: headers,
          compress: true,
        },
        "/api/active-fires": {
          origin: apiOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
          cachePolicy: new cloudfront.CachePolicy(this, "ActiveFiresCache", {
            comment: "aeros GOES-19 active fires, refreshed every 10 minutes",
            defaultTtl: Duration.minutes(2),
            minTtl: Duration.seconds(0),
            maxTtl: Duration.minutes(5),
            enableAcceptEncodingGzip: true,
            enableAcceptEncodingBrotli: true,
          }),
          responseHeadersPolicy: headers,
          compress: true,
        },
        "/api/alerts/*": {
          origin: alertsOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: headers,
        },
        "/api/*": {
          origin: apiOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: headers,
          compress: true,
        },
      },
    });

    new CfnOutput(this, "WebUrl", { value: `https://${this.distribution.domainName}` });
    new CfnOutput(this, "WebBucketName", { value: this.bucket.bucketName });
    new CfnOutput(this, "DistributionId", { value: this.distribution.distributionId });
  }

  private apiFunction(props: WebStackProps): lambda.Function {
    const logGroup = new logs.LogGroup(this, "ApiHandlerLogs", {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const fn = new lambda.Function(this, "ApiHandler", {
      description: "aeros calendar, hotspot CSV and early warning",
      runtime: lambda.Runtime.PYTHON_3_12,
      architecture: lambda.Architecture.ARM_64,
      handler: "aeros_api.handler.handler",
      code: lambda.Code.fromAsset(API_LAMBDA_DIR, {
        exclude: ["*", ".*", "!aeros_api", "!aeros_api/*.py"],
      }),
      layers: [this.layer],
      memorySize: 512,
      timeout: Duration.seconds(25),
      reservedConcurrentExecutions: props.apiReservedConcurrency || undefined,
      logGroup,
      environment: {
        DATA_BUCKET: props.dataBucket.bucketName,
        CELLS_KEY: DATA_LAYOUT.cellsKey,
        HOTSPOTS_KEY: DATA_LAYOUT.hotspotsKey,
        EARLY_WARNING_KEY: DATA_LAYOUT.earlyWarningKey,
        GOES_LATEST_KEY: DATA_LAYOUT.goesLatestKey,
        DUCKDB_HTTPFS: "/opt/duckdb/httpfs.duckdb_extension",
        MAX_CELLS: "20000",
        MAX_CSV_ROWS: "50000",
      },
    });
    props.dataBucket.grantRead(fn, `${DATA_LAYOUT.harmonizedPrefix}*`);
    props.dataBucket.grantRead(fn, DATA_LAYOUT.earlyWarningKey);
    props.dataBucket.grantRead(fn, DATA_LAYOUT.goesLatestKey);
    return fn;
  }

  private alertsFunction(props: WebStackProps): lambda.Function {
    const logGroup = new logs.LogGroup(this, "AlertsHandlerLogs", {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const fn = new lambda.Function(this, "AlertsHandler", {
      description: "aeros alert subscriptions and fire reports",
      runtime: lambda.Runtime.PYTHON_3_12,
      architecture: lambda.Architecture.ARM_64,
      handler: "alerts_api.handler",
      code: lambda.Code.fromAsset(REFRESH_LAMBDA_DIR, { exclude: REFRESH_CODE_EXCLUDE }),
      layers: [this.layer],
      memorySize: 256,
      timeout: Duration.seconds(25),
      logGroup,
      environment: {
        SUBSCRIPTIONS_TABLE: props.subscriptionsTable.tableName,
        FIRMS_AREA: props.firmsArea,
        ALERT_WEB_URL: props.webUrl,
        ALERT_EMAIL_FROM_PARAMETER: ALERT_PARAMETERS.emailFrom,
        ALERT_RESEND_KEY_PARAMETER: ALERT_PARAMETERS.resendKey,
        ALERT_TELEGRAM_BOT_PARAMETER: SUBSCRIPTION_PARAMETERS.telegramBot,
        VAPID_PUBLIC_KEY_PARAMETER: PUSH_PARAMETERS.vapidPublicKey,
        DATA_BUCKET: props.dataBucket.bucketName,
        GOES_LATEST_KEY: DATA_LAYOUT.goesLatestKey,
        RAW_PREFIX: DATA_LAYOUT.rawFirmsPrefix,
      },
    });
    grantSubscriptionsTable(fn, props.subscriptionsTable);
    grantFireCheck(fn, props.dataBucket);
    grantParameters(this, fn, [
      ALERT_PARAMETERS.emailFrom,
      ALERT_PARAMETERS.resendKey,
      PUSH_PARAMETERS.vapidPublicKey,
      SUBSCRIPTION_PARAMETERS.telegramBot,
    ]);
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
    return fn;
  }

  private securityHeaders(): cloudfront.ResponseHeadersPolicy {
    return new cloudfront.ResponseHeadersPolicy(this, "SecurityHeaders", {
      comment: "aeros web security headers",
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          contentSecurityPolicy: [
            "default-src 'self'",
            "script-src 'self' 'wasm-unsafe-eval'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob: https:",
            "font-src 'self' data:",
            "connect-src 'self' https:",
            "worker-src 'self' blob:",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'none'",
            "upgrade-insecure-requests",
          ].join("; "),
          override: true,
        },
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(365),
          includeSubdomains: true,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: {
          referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN,
          override: true,
        },
      },
      customHeadersBehavior: {
        customHeaders: [
          {
            header: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=()",
            override: true,
          },
          { header: "Cross-Origin-Opener-Policy", value: "same-origin", override: true },
        ],
      },
    });
  }
}
